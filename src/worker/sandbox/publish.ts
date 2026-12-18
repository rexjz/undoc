import { validContent, validPath } from '../documents/validation.ts'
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
  const exports: { key: string; bytes: Uint8Array; name: string; url: string }[] = []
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
      exports.push({ key, name, bytes, url })
    } else {
      const content = decoder.decode(bytes)
      validContent(content)
      drafts.set(path, content)
    }
  }

  if (!drafts.size) return []
  // R2 cannot join the SQLite transaction. Upload first, then publish every
  // link and text change together. Include a failed PUT whose outcome is unknown.
  const attempted: string[] = []
  try {
    for (const { key, name, bytes } of exports) {
      signal.throwIfAborted()
      attempted.push(key)
      const object = await bucket.put(key, bytes, {
        customMetadata: { filename: encodeURIComponent(name), image: '' },
        httpMetadata: { contentType: 'application/pdf' },
      })
      if (!object) throw new Error('PDF upload failed')
    }
    signal.throwIfAborted()
    workspace.stageBatch(drafts)
  } catch (error) {
    if (attempted.length) {
      // Deleting these new UUIDs is idempotent, even if the first request
      // completed but lost its response. Surface a persistent cleanup failure.
      try {
        await bucket.delete(attempted)
      } catch {
        try {
          await bucket.delete(attempted)
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Batch failed and PDF cleanup failed')
        }
      }
    }
    throw error
  }
  return exports.map(item => item.url)
}
