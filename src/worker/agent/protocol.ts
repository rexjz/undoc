import { getToolName, isToolUIPart, type UIMessage } from 'ai'
import { z } from 'zod'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const opaque = z.string().min(1).max(256)
const prompt = z.object({
  id,
  role: z.literal('user'),
  parts: z.tuple([z.object({ type: z.literal('text'), text: z.string().min(1).max(16000) })]),
})

const frame = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cf_agent_use_chat_request'), id, init: z.object({ body: z.string() }) }),
  z.object({
    type: z.literal('cf_agent_tool_approval'),
    approvalId: opaque,
    toolCallId: opaque,
    approved: z.boolean(),
    paths: z.array(z.string().min(1).max(1024)).min(1).max(512).optional(),
  }),
  z.object({ type: z.literal('cf_agent_stream_resume_request'),
    probeId: opaque.optional(), requestIds: z.array(opaque).max(8).optional() }),
  z.object({ type: z.literal('cf_agent_stream_resume_ack'), id: opaque }),
  z.object({ type: z.literal('cf_agent_chat_request_cancel'), id: opaque.optional(),
    continuation: z.literal(true).optional() }),
])

export function parseFrame(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 8 * 1024 * 1024) return
  try {
    return frame.safeParse(JSON.parse(raw)).data
  } catch {
    return
  }
}

export type Approval = Extract<z.infer<typeof frame>, {type: 'cf_agent_tool_approval'}>

// The SDK accepts complete transcripts, including tool parts, edits and new
// system messages. Forward only a fresh user question. It loads its own history.
const submission = z.object({
  trigger: z.literal('submit-message'), messages: z.array(z.unknown()),
  sessionId: id.optional(),
})

export function parseSubmission(body: string) {
  try {
    const data = submission.safeParse(JSON.parse(body)).data
    if (!data) return
    const message = prompt.safeParse(data.messages.at(-1)).data
    if (message?.parts[0].text.trim() && !message.id.startsWith('compaction_')) return {
      message, sessionId: data.sessionId,
    }
  } catch {
    return
  }
}

export interface Draft {
  runId: string
  questionId: string
  requestId: string
  // Only set by the authenticated server at admission. Legacy drafts and
  // pending manual reviews must never inherit a new deployment's default.
  auto?: {
    actor: { user: string, session: string, space: string }
    summary?: string
    failed?: boolean
  }
  review?: {
    toolCallId: string
    summary: string
    decision?: Approval
  }
}

export function matchesReview(message: UIMessage | undefined, draft: Draft, decision: Approval,
  state: 'approval-requested' | 'approval-responded') {
  if (message?.role !== 'assistant' || !draft.review ||
    decision.toolCallId !== draft.review.toolCallId) return false
  const { summary } = draft.review
  return message.parts.some(part => {
    if (!isToolUIPart(part) || getToolName(part) !== 'commit_staging' ||
      part.state !== state || part.toolCallId !== decision.toolCallId ||
      part.approval.id !== decision.approvalId) return false
    const input = part.input as {runId?: unknown, summary?: unknown} | undefined
    return input?.runId === draft.runId && input.summary === summary &&
      (part.state === 'approval-requested' || part.approval.approved === true)
  })
}

export function validSelection(decision: Approval, changes: {path: string}[]) {
  if (!changes.length) return false
  if (!decision.paths) return true
  const paths = new Set(changes.map(change => change.path))
  return decision.approved && decision.paths.length > 0 &&
    decision.paths.every(path => paths.delete(path))
}

export type Route = 'chat' | 'documents' | 'sessions' | 'history' | 'destroy' | 'revoke' | 'propose' | 'decide'

// Check the full path before the SDK can dispatch suffix-based get-messages,
// subagents, or upgrades. In particular /docs/get-messages must never reach it.
export function route(request: Request): Route | undefined {
  const path = new URL(request.url).pathname
  const upgrade = request.headers.get('upgrade')?.toLowerCase() === 'websocket'
  if (!upgrade && request.method === 'DELETE') {
    if (path === '/internal/destroy') return 'destroy'
    if (path === '/internal/revoke') return 'revoke'
  }
  const space = request.headers.get('x-undoc-space')
  const role = request.headers.get('x-undoc-role')
  if (!space || !request.headers.get('x-undoc-user') || !role ||
    !['owner', 'editor', 'viewer'].includes(role)) return
  const docs = '/api/spaces/' + space + '/docs/'
  if (role === 'owner' && !upgrade && request.method === 'POST') {
    if (path === '/internal/mcp/stage') return 'propose'
    if (path === docs + 'proposal') return 'decide'
  }
  if (path.startsWith(docs)) {
    if (upgrade) return path === docs + 'ws' && request.method === 'GET' ? 'documents' : undefined
    if (role === 'viewer' && (request.method !== 'GET' || path === docs + 'changes')) return
    if (/^[a-z]+$/.test(path.slice(docs.length))) return 'documents'
    return
  }
  if (role === 'viewer') return
  const chat = '/agents/space-do/' + space
  if (upgrade) return (path === chat || path === chat + '/') && request.method === 'GET' ? 'chat' : undefined
  if (path === chat + '/sessions' && ['GET', 'POST'].includes(request.method)) return 'sessions'
  if (path === chat + '/get-messages' && request.method === 'GET') return 'history'
}
