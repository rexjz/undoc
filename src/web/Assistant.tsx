import { hint, link, menuItem, muted, notice, primary, rows, topbar } from './classes'
import type { SessionLocale } from '../locale'
import { messages } from './messages'
import { useI18n, LanguageSwitch } from './i18n'
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { useAgent } from 'agents/react'
import { useAgentChat } from '@cloudflare/ai-chat/react'
import { getToolName, isToolUIPart, type UIMessage } from 'ai'
import { ArrowUp, Check, FileText, History, Pencil, Plus, Sparkle, Square, Terminal, X } from 'lucide-react'
import { message, request } from './api'
import { Alert, IconButton, InputForm, Loading, Modal, Spark, useTask } from './ui'
import { Markdown } from './Markdown'
import { Boundary } from './recovery'

const Review = lazy(() => import('./Review'))
type Props = {
  id: string; path?: string; revision: number; hide: () => void; save: () => Promise<boolean>; open: (path: string) => void
}
type Sessions = { enabled: boolean; requireApproval: boolean; activeId: string; sessions: { id: string; title: string; createdAt: number; locale: SessionLocale }[] }
export default function Assistant(props: Props) {
  const { t, language, locale, dateTime, pending: savingLanguage } = useI18n()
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
  const policy = sessions?.sessions.find(s => s.id === sessions.activeId)?.locale ?? null
  const close = () => { setModal(undefined); task.setError('') }
  async function switchTo(data: { id: string } | { title: string }) {
    const result = await request<Sessions>(url, 'POST', data)
    ++sequence.current
    setSessions(result)
    setError('')
    close()
  }
  return <>
    <header className={topbar + ' gap-1.5 pr-3 pl-5 phone:px-2'}>
      <Spark /><h2 className="min-w-0 flex-1 pl-1 text-[15px] tracking-tight">{t.assistant}</h2>
      <IconButton title={t.chatHistory} disabled={!sessions} onClick={() => setModal('history')}><History /></IconButton>
      <IconButton title={t.newChat} disabled={!sessions?.enabled || savingLanguage} onClick={() => setModal('new')}><Plus /></IconButton>
      <IconButton title={t.closeAssistant} onClick={props.hide}><X /></IconButton>
    </header>
    {error && <div className={notice}><Alert error={error} /><button className={link} onClick={() => setRetry(v => v + 1)}>{t.retry}</button></div>}
    {sessions ? <Boundary key={sessions.activeId} fallback={<div className={hint}>{t.chatError}<button className={link} onClick={props.hide}>{t.closeAssistant}</button></div>}>
      <AfterCleanup>
        <Conversation {...props} policy={policy} sessionId={sessions.activeId} enabled={sessions.enabled} requireApproval={sessions.requireApproval} />
      </AfterCleanup>
    </Boundary> : !error && <Loading />}
    {modal === 'new' && <Modal title={t.newChat} close={close}>
      <InputForm label={t.chatName} value={t.untitledChat} submit={t.createChat} hint={t.chatHelp(language(locale))}
        action={title => switchTo({ title })} />
    </Modal>}
    {modal === 'history' && <Modal title={t.chatHistory} close={close} busy={task.pending}>
      <p className={muted}>{t.sharedChat}</p>
      <Alert error={task.error} />
      <div className={rows}>{sessions?.sessions.map(s => <button key={s.id} className={menuItem} onClick={() =>
        s.id === sessions.activeId ? close() : task.run(() => switchTo({ id: s.id }))}>
        <span className="min-w-0 flex-1">{s.title || t.defaultChat}
          <small>{dateTime(s.createdAt)}{s.locale && ' · ' + language(s.locale)}</small>
        </span>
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

const suggestion = 'flex w-full items-center justify-start rounded-md border border-line px-3 py-2.5 text-left text-accent hover:bg-wash compact:min-h-11'
const output = 'my-2 max-h-[218px] overflow-auto rounded-md border border-line bg-code-bg p-3 whitespace-pre-wrap wrap-anywhere text-body'

type Part = UIMessage['parts'][number]
function Conversation({ id, path, enabled, requireApproval, save, open, policy, sessionId }: Props &
  { policy: SessionLocale; sessionId: string } & Pick<Sessions, 'enabled' | 'requireApproval'>) {
  const { t, locale, language, pending: savingLanguage } = useI18n()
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
    prepareSendMessagesRequest: ({ messages }) => ({ body: { messages: messages.slice(-1), sessionId } }),
  })
  const busy = chat.isRecovering || chat.isStreaming || chat.status === 'submitted'
  const approval = chat.messages.at(-1)?.parts.find(part =>
    isToolUIPart(part) && getToolName(part) === 'commit_staging' && part.state === 'approval-requested')
  const pending = approval && isToolUIPart(approval) && approval.state === 'approval-requested' ? approval : null
  const draft = pending?.input as { runId: string; summary: string } | undefined
  const disabled = (!policy && savingLanguage) || !enabled || !!pending || !connected || sending
  useEffect(() => {
    if (!pending) setReview(false)
    if (list.current && follow.current) list.current.scrollTop = list.current.scrollHeight
  }, [chat.messages, busy, pending])
  async function send() {
    if (disabled || busy || !text.trim()) return
    setProblem('')
    setSending(true)
    try {
      if (!await save()) throw new Error('Save the current document before continuing.')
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
    if (!pending || !connected) throw new Error('Connection lost. Please try again.')
    if (approved && !await save()) throw new Error('Save the current document before continuing.')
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
    if (part.type === 'data-undoc-apply') {
      const { status, count } = part.data as { status: string; count: number }
      if (status === 'applied') return <p key={index} className={muted} role="status">
        {t.applied(count)}
      </p>
      return <Alert key={index}>{status === 'conflict' ? t.applyConflict
        : status === 'denied' ? t.applyDenied : t.applyFailed}</Alert>
    }
    if (!isToolUIPart(part)) return null
    const tool = getToolName(part)
    if (pending && part.toolCallId === pending.toolCallId && draft) return <div className="my-4 border-l-2 border-accent py-1 pl-3 wrap-anywhere" key={index}>
      <strong>{t.waitingReview}</strong><p className="mt-2 mb-4">{draft.summary}</p>
      <button className={primary} onClick={() => setReview(true)}>{t.reviewChanges}</button>
    </div>
    const scheduled = tool === 'commit_staging' && part.state === 'output-available' &&
      (part.output as { scheduled?: boolean } | undefined)?.scheduled
    return <details key={index} className="my-2 text-[13px] text-muted">
      <summary className="flex cursor-pointer items-center gap-2 hover:text-ink after:text-[18px] after:content-['›'] [details[open]_&]:after:rotate-90"><Terminal />{scheduled ? t.record : Object.hasOwn(t.tools, tool) ? t.tools[tool as keyof typeof t.tools] : tool} · {t.toolStates[part.state]}</summary>
      <pre className={output}>{JSON.stringify(part.input, null, 2)}</pre>
      {part.state === 'output-error' && <Alert error={part.errorText} />}
      {part.state === 'output-available' && <pre className={output}>{JSON.stringify(part.output, null, 2)}</pre>}
    </details>
  }
  const sessionLocale = policy === 'legacy' ? 'zh-CN' : policy ?? locale
  const copy = messages[sessionLocale]
  const prompts = path ? copy.filePrompts : copy.spacePrompts
  const last = chat.messages.at(-1)
  const changed = last?.parts.some(part => part.type === 'data-undoc-apply' &&
    (part.data as {status: string}).status === 'applied' || isToolUIPart(part) && part.state === 'output-available' &&
    getToolName(part) === 'commit_staging' && (part.output as { committed?: boolean })?.committed)
  const followUp = changed ? copy.checkChanges : copy.followUp
  return <>
    <div className="min-h-24 flex-1 overflow-auto overscroll-contain p-5 text-[15px] wrap-anywhere phone:p-3.5" ref={list} onScroll={e => {
      const el = e.currentTarget
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72
    }}>
      {!chat.messages.length && <div className="mx-auto flex min-h-full max-w-[390px] flex-col items-start justify-center gap-3 pb-[6vh]" lang={enabled ? sessionLocale : locale}>
        <Spark />
        <h2 className="text-[20px] tracking-tight">{enabled ? copy.intro : t.disabled}</h2>
        <p className="mb-2 text-[14px] text-muted">{enabled ? copy.about : t.disabledHelp}</p>
        {enabled && prompts.map((prompt, i) => {
          const Icon = [FileText, Pencil, Sparkle][i]
          return <button className={suggestion} key={prompt} onClick={() => {
            setText((path ? copy.quotePath(path) + '\n' : '') + prompt)
            input.current?.focus()
          }}><Icon />{prompt}</button>
        })}
      </div>}
      {chat.messages.map(msg => msg.role === 'user'
        ? <div key={msg.id} className="mb-[18px] ml-auto w-fit max-w-[89%] rounded-xl rounded-br-sm bg-subtle px-3.5 py-2.5 whitespace-pre-wrap text-body">{msg.parts.map((part, i) => part.type === 'text' && <span key={i}>{part.text}</span>)}</div>
        : <div className="response mb-[22px]" key={msg.id}>{msg.parts.map(partView)}</div>)}
      {enabled && !pending && !busy && !chat.error && last?.role === 'assistant' && !text &&
        <button className={suggestion} lang={sessionLocale} onClick={() => {
          setText(followUp)
          input.current?.focus()
        }}><Sparkle />{copy.nextStep} · {followUp}</button>}
      {busy && !pending && <Loading text={chat.isRecovering ? t.recovering : t.processing} />}
    </div>
    {(!connected || chat.connectionError) && <div className={notice}>{t.connecting}<button className={link} onClick={() => agent.reconnect()}>{t.reconnect}</button></div>}
    {(problem || chat.error) && <div className={notice}><Alert error={problem || message(chat.error)} />
      <IconButton title={t.dismiss} onClick={() => { setProblem(''); chat.clearError() }}><X /></IconButton></div>}
    {!enabled && chat.messages.length > 0 && <p className={hint}>{t.noModel}</p>}
    <div className="flex flex-none flex-wrap items-center justify-between gap-x-2 px-4 text-[12px] text-muted"><span>{policy ? t.chatLanguage(language(policy)) : t.unbound}</span><LanguageSwitch /></div>
    {enabled && !pending && <p className="mx-4 text-[12px] text-muted">{requireApproval
      ? t.manual : t.automatic}</p>}
    {enabled && <form className="mx-3.5 mt-2.5 mb-[max(16px,env(safe-area-inset-bottom))] flex flex-none items-end gap-1.5 rounded-xl border border-control p-2 focus-within:border-focus focus-within:ring-2 focus-within:ring-wash" onSubmit={e => { e.preventDefault(); void send() }}>
      {path && <IconButton title={t.attachPath} onClick={() => {
        setText(value => value + copy.quotePath(path))
        input.current?.focus()
      }}><FileText /></IconButton>}
      <textarea className="field-sizing-content min-h-10 max-h-40 flex-1 resize-none px-1 py-2 text-[15px] leading-6 outline-none compact:text-[16px]" ref={input} rows={1} value={text} maxLength={16000} aria-label={t.ask}
        placeholder={pending ? t.reviewFirst : t.askHint} onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
        }} />
      {busy && !pending ? <IconButton solid title={t.stop} onClick={() => void chat.stop()}><Square fill="currentColor" /></IconButton>
        : <IconButton type="submit" solid title={t.send} disabled={!text.trim() || disabled}><ArrowUp /></IconButton>}
    </form>}
    {review && draft && <Suspense fallback={<Loading />}><Review {...{ id, connected, decide, ...draft }} close={() => setReview(false)} /></Suspense>}
  </>
}
