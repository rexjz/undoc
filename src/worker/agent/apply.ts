import type { Locale, SessionLocale } from '../../locale.ts'
import type { UIMessageChunk } from 'ai'
import type { DocumentStore } from '../documents.ts'
import { DocumentError } from '../documents/validation.ts'
import type { Draft } from './protocol.ts'

export function requiresApproval(value?: string | boolean) {
  // Treat unknown explicit values as manual, including configuration typos.
  return value !== undefined && String(value).trim().toLowerCase() !== 'false'
}

// AI SDK emits complete inputs before it knows the finish reason, then
// skips execution for the entire step on length. Explicitly fail those
// calls so ai-chat doesn't persist them as waiting for client results.
export function settleTruncatedTools(language: Locale) {
  const pending = new Set<string>()
  return new TransformStream<UIMessageChunk, UIMessageChunk>({
    transform(chunk, controller) {
      if (chunk.type === 'tool-input-available') pending.add(chunk.toolCallId)
      if (chunk.type === 'tool-approval-request' || chunk.type === 'tool-output-denied' ||
        chunk.type === 'tool-output-error' || (chunk.type === 'tool-output-available' && !chunk.preliminary)) {
        pending.delete(chunk.toolCallId)
      }
      if (chunk.type === 'finish' && chunk.finishReason === 'length') {
        for (const toolCallId of pending) controller.enqueue({
          type: 'tool-output-error', toolCallId,
          errorText: language === 'zh-CN' ? '模型输出达到长度限制，未执行此操作。'
            : 'The model reached its output limit before the tool could run.',
        })
      }
      controller.enqueue(chunk)
    },
  })
}

function failedTool(chunk: UIMessageChunk) {
  if (chunk.type === 'tool-input-error' || chunk.type === 'tool-output-error' ||
    chunk.type === 'tool-output-denied' || chunk.type === 'tool-approval-request') return true
  if (chunk.type !== 'tool-output-available' || chunk.preliminary) return false
  const result = chunk.output
  return !!result && typeof result === 'object' &&
    ('error' in result || ('exitCode' in result && result.exitCode !== 0))
}

type Store = Pick<DocumentStore, 'changes' | 'freeze' | 'commit' | 'reject'>
type Status = 'applied' | 'conflict' | 'denied' | 'failed'

// Only the server's clean end-of-stream can publish. Holding the final frame
// keeps the SDK's turn lock through the D1 recheck and the SQLite transaction.
// Provider errors are forwarded unchanged so durable retries retain the overlay.
export function applyAtFinish(docs: Store, run: Draft, signal: AbortSignal,
  canPublish: () => Promise<boolean>, save: (draft: Draft) => void, policy: SessionLocale = 'legacy') {
  const { auto, runId } = run
  if (!auto || run.review || runId.startsWith('mcp-')) throw new Error('Not an automatic chat run')
  let finish: Extract<UIMessageChunk, {type: 'finish'}> | undefined
  let interrupted = false

  async function publish(summary: string): Promise<Status> {
    try {
      await docs.freeze(runId)
      if (!await canPublish()) return 'denied'
      signal.throwIfAborted()
      await docs.commit(runId, summary)
      return 'applied'
    } catch (error) {
      return error instanceof DocumentError && error.status === 409 ? 'conflict' : 'failed'
    }
  }

  return new TransformStream<UIMessageChunk, UIMessageChunk>({
    transform(chunk, controller) {
      if (chunk.type === 'finish') {
        finish = chunk
        return
      }
      if (chunk.type === 'error' || chunk.type === 'abort') interrupted = true
      if (!auto.failed && failedTool(chunk)) {
        auto.failed = true
        save(run)
      }
      controller.enqueue(chunk)
    },
    async flush(controller) {
      if (!finish) return
      if (!interrupted && !signal.aborted) {
        const changes = await docs.changes(runId)
        const count = changes.length
        if (count) {
          const label = count === 1 ? Array.from(changes[0].path).slice(0, 120).join('') : count + (policy === 'en' ? ' files' : ' 个文件')
          const status = finish.finishReason === 'stop' && !auto.failed
            ? await publish(auto.summary ?? 'AI · ' + label) : 'failed'
          if (status !== 'applied') await docs.reject(runId)
          controller.enqueue({ type: 'data-undoc-apply', data: { status, count } })
        }
      }
      controller.enqueue(finish)
    },
  })
}
