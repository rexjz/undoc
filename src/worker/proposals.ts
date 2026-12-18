import type { DocumentStore } from './documents.ts'
import { check, DocumentError, jsonBody, validContent, validPath, validVersion } from './documents/validation.ts'
import { json } from './http.ts'

// Only the trusted MCP dispatcher can stage. Decisions arrive via a separate
// owner-only cookie-authenticated browser route. Chat approval IDs never match.
export async function proposal(docs: DocumentStore, request: Request, stage: boolean, notify: () => void) {
  try {
    check(request.headers.get('x-undoc-role') === 'owner', 'Owner required', 403)
    check(request.headers.get('content-type')?.split(';')[0] === 'application/json', 'Expected JSON', 415)
    const body = await jsonBody(request)
    const { runId } = body
    check(typeof runId === 'string' && /^mcp-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(runId),
      'Invalid proposal')
    if (stage) {
      const path = validPath(body.path)
      const version = validVersion(body.version)
      validContent(body.content)
      const file = await docs.read(path, runId)
      check((file?.version ?? 0) === version, 'File changed', 409)
      check(file?.content !== body.content, 'No changes', 409)
      await docs.stage(runId, path, body.content)
      await docs.freeze(runId)
      notify()
      return json({ runId, path, staged: true, status: 'pending-review' })
    }
    check(typeof body.approved === 'boolean', 'Invalid decision')
    const [change] = await docs.changes(runId)
    check(change, 'Proposal already processed', 409)
    if (body.approved) await docs.commit(runId, 'MCP: ' + change.path.slice(0, 160))
    else await docs.reject(runId)
    return json({ ok: true })
  } catch (error) {
    if (error instanceof DocumentError) return json({ error: error.message }, error.status)
    throw error
  }
}
