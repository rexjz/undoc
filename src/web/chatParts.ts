import { getToolName, isToolUIPart, type DynamicToolUIPart, type ToolUIPart, type UIMessage } from 'ai'

export type Call = ToolUIPart | DynamicToolUIPart
type Block =
  | { kind: 'user'; key: string; text: string }
  | { kind: 'text'; key: string; text: string }
  | { kind: 'apply'; key: string; status: string; count: number }
  | { kind: 'tools'; key: string; calls: Call[] }

export function toolState(call: Call) {
  if (call.state === 'approval-responded' && !call.approval.approved) return 'output-denied'
  if (call.state !== 'output-available') return call.state
  if (call.preliminary) return 'input-available'
  const result = call.output
  if (result && typeof result === 'object' &&
    ('error' in result || ('exitCode' in result && result.exitCode !== 0))) return 'output-error'
  return call.state
}

export function toolSummary(call: Call) {
  const input = call.input as Record<string, unknown> | undefined
  const value = input?.path ?? input?.query ?? input?.prefix ?? input?.script ?? input?.summary
  return typeof value === 'string' ? value.slice(0, 160).replace(/\s+/g, ' ').trim() : ''
}

// Group what a reader sees. A step, reasoning part or empty text delta does
// not interrupt a run, even across adjacent assistant messages.
export function chatBlocks(messages: UIMessage[]) {
  const blocks: Block[] = []
  let run: Call[] | undefined
  for (const message of messages) {
    const { id, role, parts } = message
    if (role === 'user') {
      run = undefined
      const text = parts.map(p => p.type === 'text' ? p.text : '').join('')
      if (text.trim()) blocks.push({ kind: 'user', key: id, text })
      continue
    }
    for (const [index, part] of parts.entries()) {
      const key = id + ':' + index
      if (part.type === 'text' && part.text.trim()) {
        blocks.push({ kind: 'text', key, text: part.text })
      } else if (part.type === 'data-undoc-apply') {
        const { status, count } = part.data as { status: string; count: number }
        blocks.push({ kind: 'apply', key, status, count })
      } else if (isToolUIPart(part)) {
        // A scheduled summary is a normal tool. A manual review or its
        // actual save result must stay visible on its own.
        const separate = part.state === 'approval-requested' || (getToolName(part) === 'commit_staging' &&
          part.state !== 'input-streaming' && part.state !== 'input-available' &&
          !(part.state === 'output-available' && (part.output as { scheduled?: boolean })?.scheduled))
        if (!run || separate) {
          run = []
          blocks.push({ kind: 'tools', key: id + ':tool:' + part.toolCallId, calls: run })
        }
        run.push(part)
        if (!separate) continue
      } else continue
      run = undefined
    }
  }
  return blocks
}
