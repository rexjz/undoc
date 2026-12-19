import type { Locale } from '../../locale.ts'
import { tool } from 'ai'
import { z } from 'zod'
import type { DocumentStore } from '../documents.ts'
import { DocumentError } from '../documents/validation.ts'
import { excerpt } from './context.ts'
import type { Draft } from './protocol.ts'

type Store = Pick<DocumentStore, 'list' | 'read' | 'search' | 'stage' | 'stageBatch' | 'changes' | 'freeze' | 'commit' | 'reject'>
type Batch = Parameters<Store['stageBatch']>[1]

// The VM receives only run-bound overlay operations.
export type Shell = (script: string, signal: AbortSignal, workspace: {
  list(): ReturnType<Store['list']>
  read(path: string): ReturnType<Store['read']>
  stage(path: string, content: string | null): Promise<void>
  stageBatch(edits: Batch): void
}) => Promise<{stdout: string, stderr: string, exitCode: number}>

const path = z.string().min(1).max(1024)
const commitInput = z.object({ runId: z.string().max(256), summary: z.string().trim().min(1).max(240) })

const en = {
  automatic: 'Applied together at successful completion.',
  manual: 'Requires later commit_staging for review.',
  list: 'List workspace paths, including drafts. Use a directory prefix to narrow results.',
  search: 'Find documents containing the search terms, including current drafts.',
  read: 'Read a text file or its draft in pages of 12000 UTF-16 code units.',
  write: 'Stage a new file or replace its entire text. ',
  edit: 'Stage a single exact replacement. Include enough surrounding text to match uniquely. ',
  remove: 'Stage deletion of one file. ',
  shell: 'Run a Linux script in /workspace with no network. Use rg, jq, awk, sed, sqlite3, qjs, micropython, tcc, typst or diff. 15s limit. Only successful commands stage UTF-8 file changes. Output PDFs in /workspace produce a staged .pdf.md link. ',
  finalize: 'Finalize this run and set its history summary. The server applies it after a successful final reply. Call once after all writes.',
  request: 'Request human review of the entire frozen draft. Call alone, after staging is complete.',
  denied: 'Invalid or closed run. Stage changes before requesting review.',
}
const descriptions = {
  en,
  'zh-CN': {
    automatic: '任务成功结束时统一保存。',
    manual: '之后需调用 commit_staging 请求审阅。',
    list: '列出工作区路径，包括草稿。可指定目录前缀缩小范围。',
    search: '查找包含搜索词的文档，包括当前草稿。',
    read: '分页读取文本文件或其草稿，每页 12000 个 UTF-16 代码单元。',
    write: '暂存新文件或替换整个文件的内容。',
    edit: '暂存一次精确替换，包含足够的上下文以确保唯一匹配。',
    remove: '暂存删除一个文件的操作。',
    shell: '在无网络的 /workspace 中运行 Linux 脚本，可使用 rg、jq、awk、sed、sqlite3、qjs、micropython、tcc、typst 或 diff。限时 15 秒。仅在命令成功时暂存 UTF-8 文件改动。输出到 /workspace 的 PDF 会生成暂存的 .pdf.md 链接。',
    finalize: '结束本轮修改并设置版本摘要。完成所有写入后调用一次，服务端会在最终回复成功结束后保存。',
    request: '请求人工审阅全部冻结草稿。完成所有暂存后单独调用。',
    denied: '任务无效或已结束。请求审阅前请先暂存变更。',
  },
} satisfies Record<Locale, typeof en>

export function workspaceTools(docs: Store, draft: Draft, save: (draft: Draft) => void,
  authorized: boolean, signal: AbortSignal, shell?: Shell, language: Locale = 'en') {
  const copy = descriptions[language]
  const { runId } = draft
  const automatic = !!draft.auto && !draft.review
  const savePolicy = automatic ? copy.automatic : copy.manual
  const assertWritable = () => {
    signal.throwIfAborted()
    if (draft.review) throw new Error('Review has already started')
    if (draft.auto?.summary) throw new Error('Changes already finalized')
  }
  const workspace = {
    list: () => docs.list(runId),
    read: (path: string) => docs.read(path, runId),
    stage: async (path: string, content: string | null) => {
      assertWritable()
      await docs.stage(runId, path, content)
    },
    stageBatch: (edits: Batch) => {
      assertWritable()
      docs.stageBatch(runId, edits)
    },
  }
  const stage = async (path: string, content: string | null) => {
    await workspace.stage(path, content)
    return { path, runId, staged: true }
  }

  // SDK 7 invokes this policy both when requesting approval and when
  // validating a previously approved call before execute().
  async function requireReview(input: z.infer<typeof commitInput>, {toolCallId}: {toolCallId: string}) {
    signal.throwIfAborted()
    if (automatic) return undefined
    const denied = { type: 'denied', reason: copy.denied } as const
    if (input.runId !== runId || !toolCallId || toolCallId.length > 256 ||
      /[\u0000-\u001f\u007f-\u009f]/.test(input.summary)) return denied
    if (draft.review) {
      return authorized && draft.review.toolCallId === toolCallId &&
        draft.review.summary === input.summary ? 'user-approval' as const : denied
    }
    if (!(await docs.changes(runId)).length || draft.review) return denied
    draft.review = { toolCallId, summary: input.summary }
    try {
      await docs.freeze(runId)
      save(draft)
    } catch (error) {
      delete draft.review
      if (error instanceof DocumentError) return denied
      throw error
    }
    return 'user-approval' as const
  }

  const tools = {
    list_files: tool({
      description: copy.list,
      inputSchema: z.object({ prefix: z.string().max(1024).optional(), offset: z.number().int().nonnegative().optional() }),
      execute: async ({prefix = '', offset = 0}) => {
        const entries = (await workspace.list()).filter(entry => entry.path.startsWith(prefix))
        return { total: entries.length, entries: entries.slice(offset, offset + 60).map(({path,type}) => ({path,type})) }
      },
    }),
    search_docs: tool({
      description: copy.search,
      inputSchema: z.object({ query: z.string().min(1).max(256) }),
      execute: async ({query}) => (await docs.search(query, runId)).slice(0, 20)
        .map(({path, snippet}) => ({path, snippet: excerpt(snippet, 400)})),
    }),
    read_file: tool({
      description: copy.read,
      inputSchema: z.object({ path, offset: z.number().int().nonnegative().optional() }),
      execute: async ({path, offset = 0}) => {
        const file = await workspace.read(path)
        if (!file) return { path, found: false }
        return { path, length: file.content.length, offset, content: file.content.slice(offset, offset + 12000) }
      },
    }),
    write_file: tool({
      description: copy.write + savePolicy,
      inputSchema: z.object({ path, content: z.string().max(64000) }),
      execute: ({path, content}) => stage(path, content),
    }),
    edit_file: tool({
      description: copy.edit + savePolicy,
      inputSchema: z.object({ path, find: z.string().min(1).max(16000), replace: z.string().max(32000) }),
      execute: async ({path, find, replace}) => {
        const file = await workspace.read(path)
        const at = file?.content.indexOf(find) ?? -1
        if (!file || at < 0 || file.content.indexOf(find, at + 1) >= 0) return {error: 'Expected one exact match'}
        return stage(path, file.content.slice(0, at) + replace + file.content.slice(at + find.length))
      },
    }),
    delete_file: tool({
      description: copy.remove + savePolicy,
      inputSchema: z.object({ path }),
      execute: ({path}) => stage(path, null),
    }),
    ...(shell ? { run_bash: tool({
      description: copy.shell + savePolicy,
      inputSchema: z.object({ script: z.string().min(1).max(16000) }),
      execute: async ({script}) => {
        assertWritable()
        const result = await shell(script, signal, workspace)
        return { exitCode: result.exitCode, stdout: excerpt(result.stdout, 8000), stderr: excerpt(result.stderr, 2000) }
      },
    }) } : {}),
    commit_staging: tool({
      description: automatic
        ? copy.finalize
        : copy.request,
      inputSchema: commitInput,
      execute: async (input, {toolCallId}) => {
        signal.throwIfAborted()
        if (automatic && draft.auto) {
          if (input.runId !== runId || draft.auto.summary || /[\u0000-\u001f\u007f-\u009f]/.test(input.summary)) {
            return { committed: false, error: 'Invalid or closed run' }
          }
          if (!(await docs.changes(runId)).length) return { committed: false, unchanged: true }
          // No early commit. Cancellation or failure during the final model
          // step must still discard the entire batch.
          draft.auto.summary = input.summary
          save(draft)
          return { scheduled: true, runId }
        }
        const review = draft.review
        if (!authorized || !review?.decision?.approved || review.toolCallId !== toolCallId ||
            runId !== input.runId || review.summary !== input.summary) {
          return { committed: false, error: 'No matching server approval' }
        }
        const { paths } = review.decision
        // Consume before crossing the async storage boundary. DocumentStore
        // also closes individual paths transactionally, so retries fail closed.
        authorized = false
        try {
          await docs.commit(runId, review.summary, paths)
          return { committed: true, accepted: paths ?? 'all', discardedRemainder: !!paths }
        } catch (error) {
          if (!(error instanceof DocumentError)) throw error
          return { committed: false, error: error.message, discarded: true }
        } finally {
          if ((await docs.changes(runId)).length) await docs.reject(runId)
        }
      },
    }),
  }
  return { tools, requireReview }
}
