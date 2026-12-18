import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { useAgent } from 'agents/react'
import { useAgentChat } from '@cloudflare/ai-chat/react'
import { getToolName, isToolUIPart, type UIMessage } from 'ai'
import { ArrowUp, Check, FileText, History, Pencil, Plus, Sparkle, Square, Terminal, X } from 'lucide-react'
import { dateTime, message, request } from './api'
import { Alert, IconButton, InputForm, Loading, Modal, useTask } from './ui'
import { Markdown } from './Markdown'
import { Boundary } from './recovery'

const Review = lazy(() => import('./Review'))
type Props = {
  id: string; path?: string; revision: number; hide: () => void; save: () => Promise<boolean>; open: (path: string) => void
}
type Sessions = { enabled: boolean; activeId: string; sessions: { id: string; title: string; createdAt: number }[] }
const tools: Record<string, string> = {
  search_docs: '检索文档', list_files: '浏览目录', read_file: '读取文档', write_file: '撰写草稿',
  edit_file: '编辑草稿', delete_file: '标记删除', commit_staging: '合并草稿', run_bash: '执行命令',
}
const toolStates: Record<string, string> = {
  'input-streaming': '准备中', 'input-available': '执行中', 'output-available': '已完成',
  'output-error': '出错', 'output-denied': '已拒绝', 'approval-responded': '已回复', 'approval-requested': '等待审阅',
}

export default function Assistant(props: Props) {
  const url = '/agents/space-do/' + encodeURIComponent(props.id) + '/sessions'
  const [sessions, setSessions] = useState<Sessions>()
  const [modal, setModal] = useState<'history' | 'new'>()
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const task = useTask()
  const sequence = useRef(0)
  useEffect(() => {
    const abort = new AbortController()
    const token = ++sequence.current
    request<Sessions>(url, 'GET', undefined, abort.signal).then(result => {
      if (sequence.current === token) { setSessions(result); setError('') }
    }).catch(e => { if (!abort.signal.aborted && sequence.current === token) setError(message(e)) })
    return () => abort.abort()
  }, [url, props.revision, retry])
  const close = () => { setModal(undefined); task.setError('') }
  async function switchTo(data: { id: string } | { title: string }) {
    const result = await request<Sessions>(url, 'POST', data)
    ++sequence.current
    setSessions(result)
    setError('')
    close()
  }
  return <>
    <header className="topbar">
      <img src="/spark.svg" alt="" /><h2 className="fill">AI 助手</h2>
      <IconButton title="对话历史" disabled={!sessions} onClick={() => setModal('history')}><History /></IconButton>
      <IconButton title="新建对话" disabled={!sessions?.enabled} onClick={() => setModal('new')}><Plus /></IconButton>
      <IconButton title="关闭助手" onClick={props.hide}><X /></IconButton>
    </header>
    {error && <div className="notice"><Alert>{error}</Alert><button className="link" onClick={() => setRetry(v => v + 1)}>重试</button></div>}
    {sessions ? <Boundary key={sessions.activeId} fallback={<div className="hint">无法载入对话。<button className="link" onClick={props.hide}>关闭助手</button></div>}>
      <AfterCleanup>
        <Conversation {...props} enabled={sessions.enabled} />
      </AfterCleanup>
    </Boundary> : !error && <Loading />}
    {modal === 'new' && <Modal title="新建对话" close={close}>
      <InputForm label="对话名称" value="新对话" submit="新建并切换" hint="切换后，空间中的所有编辑者将看到此对话。"
        action={title => switchTo({ title })} />
    </Modal>}
    {modal === 'history' && <Modal title="对话历史" close={close} busy={task.pending}>
      <p className="muted">当前对话在空间内共享，切换将同步到所有设备。</p>
      <Alert>{task.error}</Alert>
      <div className="rows">{sessions?.sessions.map(s => <button key={s.id} className="row" onClick={() =>
        s.id === sessions.activeId ? close() : task.run(() => switchTo({ id: s.id }))}>
        <span className="fill">{s.title === 'Chat' ? '默认对话' : s.title}<small>{dateTime(s.createdAt)}</small></span>
        {s.id === sessions.activeId && <Check />}
      </button>)}</div>
    </Modal>}
  </>
}

// The SDK caches initial messages by agent address until the previous hook's
// effect cleanup. Commit one render without a chat on session switches so
// the next conversation never reuses the previous session's transcript.
function AfterCleanup({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  useEffect(() => { setReady(true) }, [])
  return ready ? <Suspense fallback={<Loading />}>{children}</Suspense> : <Loading />
}

type Part = UIMessage['parts'][number]
function Conversation({ id, path, enabled, save, open }: Props & { enabled: boolean }) {
  const [text, setText] = useState('')
  const [connected, setConnected] = useState(false)
  const [review, setReview] = useState(false)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const follow = useRef(true)
  const agent = useAgent({ agent: 'space-do', name: id,
    onOpen: () => setConnected(true), onClose: () => setConnected(false),
  })
  const chat = useAgentChat({
    agent, syncMessagesToServer: false,
    prepareSendMessagesRequest: ({ messages }) => ({ body: { messages: messages.slice(-1) } }),
  })
  const busy = chat.isRecovering || chat.isStreaming || chat.status === 'submitted'
  const approval = chat.messages.at(-1)?.parts.find(part =>
    isToolUIPart(part) && getToolName(part) === 'commit_staging' && part.state === 'approval-requested')
  const pending = approval && isToolUIPart(approval) && approval.state === 'approval-requested' ? approval : null
  const draft = pending?.input as { runId: string; summary: string } | undefined
  const disabled = !enabled || !!pending || !connected || sending
  useEffect(() => {
    if (!pending) setReview(false)
    if (list.current && follow.current) list.current.scrollTop = list.current.scrollHeight
  }, [chat.messages, busy, pending])
  async function send() {
    if (disabled || busy || !text.trim()) return
    setProblem('')
    setSending(true)
    try {
      if (!await save()) throw new Error('请先处理当前文档的保存问题')
      const value = text.trim()
      setText('')
      follow.current = true
      await chat.sendMessage({ text: value })
    } catch (e) {
      setProblem(message(e))
      setText(text)
    } finally { setSending(false) }
  }
  async function decide(approved: boolean, paths?: string[]) {
    if (!pending || !connected) throw new Error('连接已断开，请重试')
    if (approved && !await save()) throw new Error('请先处理当前文档的保存问题')
    if (paths) {
      agent.send(JSON.stringify({ type: 'cf_agent_tool_approval', toolCallId: pending.toolCallId,
        approvalId: pending.approval.id, approved, autoContinue: true, paths }))
    } else {
      await chat.addToolApprovalResponse({ id: pending.approval.id, approved })
    }
    setReview(false)
  }
  function partView(part: Part, index: number) {
    if (part.type === 'text') return <Markdown key={index} content={part.text} open={open} />
    if (!isToolUIPart(part)) return null
    const tool = getToolName(part)
    if (pending && part.toolCallId === pending.toolCallId && draft) return <div className="approval" key={index}>
      <strong>等待审阅</strong><p>{draft.summary}</p>
      <button className="primary" onClick={() => setReview(true)}>审阅变更</button>
    </div>
    return <details key={index} className="tool">
      <summary><Terminal />{tools[tool] || tool} · {toolStates[part.state] || part.state}</summary>
      <pre>{JSON.stringify(part.input, null, 2)}</pre>
      {part.state === 'output-error' && <Alert>{part.errorText}</Alert>}
      {part.state === 'output-available' && <pre>{JSON.stringify(part.output, null, 2)}</pre>}
    </details>
  }
  const prompts = path ? ['总结本文的核心观点', '优化这篇文档的结构与表达', '基于本文，提出可执行的下一步建议']
    : ['概括空间里的文档', '帮我起草一份工作计划', '整理知识库的目录结构']
  return <>
    <div className="messages" ref={list} onScroll={e => {
      const el = e.currentTarget
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72
    }}>
      {!chat.messages.length && <div className="suggestions">
        <img src="/spark.svg" alt="" />
        <h2>{enabled ? '有什么可以帮你？' : 'AI 助手尚未启用'}</h2>
        <p>{enabled ? '我可以帮你理解文档、提炼要点、改进写作，或一起讨论设计与方案。' : '请联系管理员配置模型服务。你仍然可以查阅已有对话。'}</p>
        {enabled && prompts.map((prompt, i) => {
          const Icon = [FileText, Pencil, Sparkle][i]
          return <button key={prompt} onClick={() => {
            setText((path ? '「' + path + '」\n' : '') + prompt)
            input.current?.focus()
          }}><Icon />{prompt}</button>
        })}
      </div>}
      {chat.messages.map(msg => msg.role === 'user'
        ? <div key={msg.id} className="question">{msg.parts.map((part, i) => part.type === 'text' && <span key={i}>{part.text}</span>)}</div>
        : <div className="response" key={msg.id}>{msg.parts.map(partView)}</div>)}
      {busy && !pending && <Loading text={chat.isRecovering ? '正在恢复对话…' : '正在处理…'} />}
    </div>
    {(!connected || chat.connectionError) && <div className="notice">正在连接助手…<button className="link" onClick={() => agent.reconnect()}>重新连接</button></div>}
    {(problem || chat.error) && <div className="notice"><Alert>{problem || message(chat.error)}</Alert>
      <IconButton title="关闭提示" onClick={() => { setProblem(''); chat.clearError() }}><X /></IconButton></div>}
    {!enabled && chat.messages.length > 0 && <p className="hint">模型服务尚未配置，暂时无法发送消息。</p>}
    {enabled && <form className="composer" onSubmit={e => { e.preventDefault(); void send() }}>
      {path && <IconButton title="引用当前文档路径" onClick={() => {
        setText(value => value + '「' + path + '」')
        input.current?.focus()
      }}><FileText /></IconButton>}
      <textarea ref={input} rows={1} value={text} maxLength={16000} aria-label="向助手提问"
        placeholder={pending ? '请先审阅草稿' : '向助手提问…'} onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
        }} />
      {busy && !pending ? <IconButton className="primary" title="停止" onClick={() => void chat.stop()}><Square fill="currentColor" /></IconButton>
        : <IconButton type="submit" className="primary" title="发送" disabled={!text.trim() || disabled}><ArrowUp /></IconButton>}
    </form>}
    {review && draft && <Suspense fallback={<Loading />}><Review {...{ id, connected, decide, ...draft }} close={() => setReview(false)} /></Suspense>}
  </>
}
