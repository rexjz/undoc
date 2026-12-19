import { hint, link, menuItem, muted, notice, primary, rows, topbar } from './classes'
import type { SessionLocale } from '../locale'
import { messages } from './messages'
import { useI18n, LanguageSwitch } from './i18n'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useAgent } from 'agents/react'
import { useAgentChat } from '@cloudflare/ai-chat/react'
import { getToolName, isToolUIPart } from 'ai'
import { ArrowDown, ArrowUp, ArrowUpRight, Check, CircleCheck, CloudCheck, FileCheck, FileText, History, LoaderCircle, Pencil, Plus, Sparkle, Square, X } from 'lucide-react'
import { chatBlocks } from './chatParts'
import { ToolRun } from './ToolRun'
import { basename, message, request } from './api'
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
  const active = sessions?.sessions.find(s => s.id === sessions.activeId)
  const policy = active?.locale ?? null
  const chatLanguage = policy ? t.chatLanguage(language(policy)) : t.unbound
  const close = () => { setModal(undefined); task.setError('') }
  async function switchTo(data: { id: string } | { title: string }) {
    const result = await request<Sessions>(url, 'POST', data)
    ++sequence.current
    setSessions(result)
    setError('')
    close()
  }
  return <>
    <header className={topbar + ' gap-1 pr-2 pl-4'}>
      <Spark />
      <div className="@container min-w-0 flex-1 pl-1.5 leading-snug">
        <h2 className="truncate text-[14px] font-semibold tracking-tight" title={active?.title}>{active?.title || t.assistant}</h2>
        {sessions && <small className="block truncate" title={chatLanguage}>
          <span className="@max-[180px]:sr-only">{chatLanguage}</span>
          <span aria-hidden="true" className="@min-[180px]:hidden">{policy ? language(policy) : t.unbound}</span>
        </small>}
      </div>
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

const suggestion = 'group flex min-h-10 w-full justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-body transition-colors hover:bg-surface hover:text-accent compact:min-h-11 [&>svg]:size-4'
const arrow = <ArrowUpRight className="ml-auto text-muted group-hover:text-accent motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5" />

function Conversation({ id, path, enabled, requireApproval, save, open, policy, sessionId }: Props &
  { policy: SessionLocale; sessionId: string } & Pick<Sessions, 'enabled' | 'requireApproval'>) {
  const { t, locale, pending: savingLanguage } = useI18n()
  const [text, setText] = useState('')
  const [connected, setConnected] = useState(false)
  const [review, setReview] = useState(false)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const [away, setAway] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const follow = useRef(true)
  const lastTop = useRef(0)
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
  const blocks = useMemo(() => chatBlocks(chat.messages), [chat.messages])
  const reveal = useCallback((button: HTMLButtonElement) => {
    follow.current = false
    requestAnimationFrame(() => {
      const viewport = list.current
      const item = button.parentElement
      if (!viewport || !item || !button.isConnected) return
      // Show the newly opened content without scrolling its heading away.
      item.scrollIntoView({ block: item.offsetHeight > viewport.clientHeight ? 'start' : 'nearest' })
      if (viewport.scrollHeight <= viewport.clientHeight) follow.current = true
    })
  }, [])
  function jumpToLatest() {
    follow.current = true
    setAway(false)
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }
  useEffect(() => {
    if (!pending) setReview(false)
  }, [pending])
  // Resize also covers wrapped text, images and changes in composer height.
  // Opening tool details pauses following until the reader returns to the end.
  useEffect(() => {
    const el = list.current!
    const observer = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight
      else {
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight
        follow.current = distance <= 2
        setAway(distance > 40)
      }
    })
    observer.observe(el)
    observer.observe(transcript.current!)
    return () => observer.disconnect()
  }, [])
  async function send() {
    if (disabled || busy || !text.trim()) return
    setProblem('')
    setSending(true)
    try {
      if (!await save()) throw new Error('Save the current document before continuing.')
      const value = text.trim()
      setText('')
      jumpToLatest()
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
  const sessionLocale = policy === 'legacy' ? 'zh-CN' : policy ?? locale
  const copy = messages[sessionLocale]
  const prompts = path ? copy.filePrompts : copy.spacePrompts
  const last = chat.messages.at(-1)
  const changed = last?.parts.some(part => part.type === 'data-undoc-apply' &&
    (part.data as {status: string}).status === 'applied' || isToolUIPart(part) && part.state === 'output-available' &&
    getToolName(part) === 'commit_staging' && (part.output as { committed?: boolean })?.committed)
  const tail = blocks.at(-1)
  const latest = tail?.kind === 'tools' ? tail.calls.at(-1) : undefined
  const runningTool = latest?.state === 'input-available' || latest?.state === 'input-streaming'
  const jump = away && <IconButton className="bg-wash text-accent" title={t.latest} onClick={jumpToLatest}><ArrowDown /></IconButton>
  const followUp = changed ? copy.checkChanges : copy.followUp
  return <>
    <div className="min-h-24 flex-1">
      <div className="h-full overflow-auto overscroll-contain wrap-anywhere" ref={list} onScroll={e => {
        const el = e.currentTarget
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight
        // Stream updates can anchor content and fire a scroll event before
        // ResizeObserver runs. Only an upward scroll should break following.
        if (distance < 24) follow.current = true
        else if (el.scrollTop < lastTop.current) follow.current = false
        lastTop.current = el.scrollTop
        setAway(!follow.current && distance > 40)
      }}>
        <div ref={transcript} className="flex min-h-full flex-col gap-2.5 px-4 py-4">
          {!chat.messages.length && <div className="mx-auto my-auto w-full max-w-[360px] py-3" lang={enabled ? sessionLocale : locale}>
            <h2 className="text-[19px] font-semibold tracking-tight">{enabled ? copy.intro : t.disabled}</h2>
            <p className="mt-1 mb-4 text-[13px] leading-relaxed text-pretty text-muted">{enabled ? copy.about : t.disabledHelp}</p>
            {enabled && prompts.map((prompt, i) => {
              const Icon = [FileText, Pencil, Sparkle][i]
              return <button className={suggestion} key={prompt} onClick={() => {
                setText((path ? copy.quotePath(path) + '\n' : '') + prompt)
                input.current?.focus()
              }}><Icon className="text-accent" />{prompt}{arrow}</button>
            })}
          </div>}
          {blocks.map(block => {
            const { key } = block
            if (block.kind === 'user') return <div key={key} className="mt-2 mb-1 ml-auto w-fit max-w-[90%] rounded-xl rounded-br-sm bg-wash px-3 py-2 whitespace-pre-wrap text-pretty text-ink first:mt-0">{block.text}</div>
            if (block.kind === 'text') return <div key={key} className="response"><Markdown content={block.text} open={open} /></div>
            if (block.kind === 'apply') return block.status === 'applied'
              ? <p key={key} role="status" className="flex items-start gap-1.5 text-[12px] text-success"><CircleCheck className="mt-0.5 size-4" />{t.applied(block.count)}</p>
              : <div key={key} className="rounded-lg bg-danger-bg px-2.5 py-1 text-[13px]"><Alert>{block.status === 'conflict' ? t.applyConflict
                : block.status === 'denied' ? t.applyDenied : t.applyFailed}</Alert></div>
            if (block.calls[0] === pending && draft) return <div key={key} className="rounded-lg border border-line bg-surface p-3">
              <strong className="flex items-center gap-2 text-[13px] font-semibold text-accent"><FileCheck />{t.waitingReview}</strong>
              <p className="mt-1 mb-3">{draft.summary}</p>
              <button className={primary + ' w-full'} onClick={() => setReview(true)}>{t.reviewChanges}</button>
            </div>
            return <ToolRun key={key} calls={block.calls} reveal={reveal} />
          })}
          {enabled && !pending && !busy && !chat.error && last?.role === 'assistant' && !text &&
            <button className={suggestion + ' border border-line'} lang={sessionLocale} onClick={() => {
              setText(followUp)
              input.current?.focus()
            }}><Sparkle className="text-accent" /><span><span className="sr-only">{copy.nextStep} · </span>{followUp}</span>{arrow}</button>}
          {busy && !pending && <div role="status" className={'flex items-center gap-2 text-[12px] text-muted ' + (runningTool && !chat.isRecovering ? 'invisible' : '')}>
            <LoaderCircle className="size-3.5 text-accent motion-safe:animate-spin" />{chat.isRecovering ? t.recovering : t.processing}
          </div>}
        </div>
      </div>
    </div>
    {(!connected || chat.connectionError) && <div role="status" className="flex flex-wrap items-center justify-between gap-x-2 bg-surface px-4 py-1 text-[13px] text-muted">
      {t.connecting}<button className={link} onClick={() => agent.reconnect()}>{t.reconnect}</button></div>}
    {(problem || chat.error) && <div className={notice}><Alert error={problem || message(chat.error)} />
      <IconButton title={t.dismiss} onClick={() => { setProblem(''); chat.clearError() }}><X /></IconButton></div>}
    <footer className="flex-none px-3 pt-1 pb-[max(12px,env(safe-area-inset-bottom))] text-[12px] text-muted">
      {enabled ? <>
        <form className="rounded-xl border border-line bg-raised p-1.5 shadow-[0_2px_8px_var(--shadow)] transition-colors focus-within:border-focus focus-within:ring-2 focus-within:ring-wash" onSubmit={e => { e.preventDefault(); void send() }}>
          <textarea className="block field-sizing-content min-h-10 max-h-40 w-full resize-none px-1.5 py-1.5 text-[14px] leading-6 text-ink outline-none compact:text-[16px]" ref={input} rows={1} value={text} maxLength={16000} aria-label={t.ask}
            placeholder={pending ? t.reviewFirst : t.askHint} onChange={e => setText(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
            }} />
          <div className="flex items-center gap-1">
            {path && <button type="button" className="min-h-8 shrink gap-1.5 px-1.5 text-secondary hover:bg-hover compact:min-h-11"
              title={t.attachPath + ' · ' + path} aria-label={t.attachPath} onClick={() => {
                setText(value => value + copy.quotePath(path))
                input.current?.focus()
              }}><FileText className="size-4" /><span className="truncate">{basename(path)}</span></button>}
            <div className="mr-auto" />
            {jump}
            <LanguageSwitch />
            {busy && !pending ? <IconButton solid className="rounded-lg" title={t.stop} onClick={() => void chat.stop()}><Square className="size-3.5" fill="currentColor" /></IconButton>
              : <IconButton type="submit" solid className="rounded-lg" title={t.send} disabled={!text.trim() || disabled}><ArrowUp className="size-5" /></IconButton>}
          </div>
        </form>
        {!pending && <p className="mt-2 flex items-start gap-1.5 px-1 leading-4">
          {requireApproval ? <FileCheck className="size-3.5" /> : <CloudCheck className="size-3.5" />}
          {requireApproval ? t.manual : t.automatic}</p>}
      </> : <div className="flex items-center justify-between gap-2">
        {chat.messages.length > 0 && <p>{t.noModel}</p>}{jump}<LanguageSwitch />
      </div>}
    </footer>
    {review && draft && <Suspense fallback={<Loading />}><Review {...{ id, connected, decide, ...draft }} close={() => setReview(false)} /></Suspense>}
  </>
}
