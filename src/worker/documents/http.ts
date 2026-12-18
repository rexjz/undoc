import type { DocumentStore } from '../documents.ts'
import { check, DocumentError, jsonBody, validPath, validVersion } from './validation.ts'

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

export async function handleDocuments(store: DocumentStore, request: Request): Promise<Response> {
  try {
    const { pathname, searchParams } = new URL(request.url)
    const match = /^\/api\/spaces\/([^/]+)\/docs\/([^/]+)$/.exec(pathname)
    check(match, 'Unknown document endpoint', 404)
    const headers = request.headers
    const role = headers.get('x-undoc-role')
    check(headers.get('x-undoc-user') && headers.get('x-undoc-space') === match[1] &&
      (role === 'owner' || role === 'editor' || role === 'viewer'), 'Forbidden', 403)
    const route = match[2]
    const method = request.method
    check(role !== 'viewer' || (method === 'GET' && route !== 'changes'), 'Forbidden', 403)
    if (method === 'PUT' || method === 'POST') {
      check(headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json',
        'Expected JSON', 415)
    }

    if (method === 'GET') {
      switch (route) {
        case 'tree': return json({ files: await store.list() })
        case 'file': {
          const file = await store.read(validPath(searchParams.get('path')))
          check(file, 'File not found', 404)
          return json(file)
        }
        case 'search': return json({ results: await store.search(searchParams.get('q') ?? '') })
        case 'history': return json({ commits: await store.history(searchParams.get('before') ?? undefined) })
        case 'changes': return json({ changes: await store.changes(searchParams.get('runId') ?? undefined) })
        case 'export': return store.export()
      }
    }
    if (route === 'file' && method === 'PUT') {
      const { path, content, type, version } = await jsonBody(request)
      check(typeof content === 'string', 'Expected file content')
      check(type === undefined || type === 'dir' || type === 'file', 'Invalid file type')
      return json(await store.save(validPath(path), content, validVersion(version), type))
    }
    if (route === 'file' && method === 'DELETE') {
      const raw = searchParams.get('version')
      check(raw && /^[1-9]\d*$/.test(raw), 'Expected a positive version')
      await store.remove(validPath(searchParams.get('path')), Number(raw))
      return json({ ok: true })
    }
    if (route === 'restore' && method === 'POST') {
      const { id, head } = await jsonBody(request)
      check(typeof id === 'string' && typeof head === 'string', 'Expected commit ID and head')
      await store.restore(id, head)
      return json({ ok: true })
    }
    if (['tree', 'file', 'search', 'history', 'changes', 'export', 'restore'].includes(route)) {
      throw new DocumentError(405, 'Method not allowed')
    }
    throw new DocumentError(404, 'Unknown document endpoint')
  } catch (error) {
    if (error instanceof DocumentError) return json({ error: error.message }, error.status)
    return json({ error: 'Document storage failed' }, 500)
  }
}
