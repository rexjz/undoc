import { encoder, validContent, validPath } from '../documents/validation.ts'
import type { Workspace, WorkspaceFs } from './workspace.ts'

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function isPdf(bytes: Uint8Array) {
  const ascii = new TextDecoder('ascii')
  return ascii.decode(bytes.subarray(0, 5)) === '%PDF-' &&
    ascii.decode(bytes.subarray(-1024)).includes('%%EOF')
}

/** Only complete, validated guest results reach the run-scoped overlay.
 * Upload binary results before staging their links. Never take an R2 key
 * from the guest, and never silently overwrite a user's Markdown for a PDF. */
export async function publish(fs: WorkspaceFs, workspace: Workspace, bucket: R2Bucket,
  spaceId: string, signal: AbortSignal) {
  const edits = await fs.changes()
  const drafts = new Map<string, string | null>()
  const exports: { path: string; key: string; bytes: Uint8Array; name: string; url: string }[] = []
  for (const [path, bytes] of edits) {
    signal.throwIfAborted()
    if (bytes === null) {
      drafts.set(path, null)
    } else if (/\.pdf$/i.test(path)) {
      if (!isPdf(bytes) || exports.length >= 4) throw new Error('Invalid PDF or too many PDFs')
      const name = path.slice(path.lastIndexOf('/') + 1)
      const id = crypto.randomUUID()
      const key = 'spaces/' + spaceId + '/assets/' + id
      const url = '/api/spaces/' + spaceId + '/assets/' + id
      let link = path + '.md'
      try { validPath(link) } catch { link = id + '.md' }
      if (edits.has(link) || drafts.has(link) || await workspace.read(link)) {
        link = id + '.md'
        if (edits.has(link) || drafts.has(link) || await workspace.read(link)) throw new Error('Link path occupied')
      }
      const label = name.replace(/[\\[\]<>*_`~&]/g, '\\$&')
      drafts.set(link, '[' + label + '](' + url + ')\n')
      exports.push({ path: link, key, name, bytes, url })
    } else {
      const content = decoder.decode(bytes)
      validContent(content)
      drafts.set(path, content)
    }
  }

  const uploaded = new Set<string>()
  const staged: { path: string; before: string | null }[] = []
  try {
    for (const { key, name, bytes } of exports) {
      signal.throwIfAborted()
      const object = await bucket.put(key, bytes, {
        customMetadata: { filename: encodeURIComponent(name), image: '' },
        httpMetadata: { contentType: 'application/pdf' },
      })
      if (!object) throw new Error('PDF upload failed')
      uploaded.add(key)
    }
    // The run API accepts one path at a time. Keep a bounded undo log of
    // the overlay (including drafts from earlier tools) in case a later
    // stage hits a reservation, version conflict or space quota.
    const previous = new Map<string, string | null>()
    let undoBytes = 0
    for (const path of drafts.keys()) {
      signal.throwIfAborted()
      const file = await workspace.read(path)
      if (file?.type === 'dir') throw new Error('Cannot replace a directory')
      undoBytes += file ? encoder.encode(file.content).length : 0
      if (undoBytes > 2 * 1024 * 1024) throw new Error('Too much text to replace')
      previous.set(path, file?.content ?? null)
    }
    // Destinations first, then unlinks. A failed rename cannot drop the only copy.
    for (const [path, content] of drafts) {
      signal.throwIfAborted()
      await workspace.stage(path, content)
      staged.push({ path, before: previous.get(path)! })
      const pdf = exports.find(item => item.path === path)
      if (pdf) uploaded.delete(pdf.key)
    }
    return exports.map(item => item.url)
  } catch (error) {
    for (const { path, before } of staged.reverse()) {
      try {
        await workspace.stage(path, before)
        const pdf = exports.find(item => item.path === path)
        if (pdf) uploaded.add(pdf.key)
      } catch {
        // Cancellation or a frozen run can forbid any further changes.
        // Keep the attachment if a staged link could still reference it.
      }
    }
    throw error
  } finally {
    if (uploaded.size) await bucket.delete([...uploaded]).catch(() => {})
  }
}
