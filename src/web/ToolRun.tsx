import { getToolName } from 'ai'
import { Check, ChevronDown, CircleAlert, CircleSlash, Layers, LoaderCircle } from 'lucide-react'
import { memo, useState } from 'react'
import { toolState, toolSummary, type Call } from './chatParts'
import { useI18n } from './i18n'

const row = 'group flex w-full items-center gap-1.5 rounded-lg px-2.5 text-left text-[12px] text-muted transition-colors hover:bg-hover compact:min-h-11 [&_svg]:size-3.5'
const output = 'max-h-52 overflow-auto rounded-md bg-code-bg p-2.5 font-mono text-[12px] leading-5 whitespace-pre-wrap wrap-anywhere'

function Summary({ call }: { call: Call }) {
  const { t } = useI18n()
  const name = getToolName(call)
  const result = call.output as { scheduled?: boolean; committed?: boolean } | undefined
  const label = name === 'commit_staging' && result?.scheduled ? t.record
    : Object.hasOwn(t.tools, name) ? t.tools[name as keyof typeof t.tools] : call.title || name
  const summary = toolSummary(call)
  const state = toolState(call)
  const failed = state === 'output-error' || state === 'output-denied'
  const running = state === 'input-streaming' || state === 'input-available'
  const status = state === 'output-available' && name === 'commit_staging' && result?.committed ? t.saved : t.toolStates[state]
  return <>
    <span className="max-w-[46%] truncate font-medium text-body" title={label}>{label}</span>
    <span className="min-w-0 flex-1 truncate" title={summary}>{summary}</span>
    <span className={'flex shrink-0 items-center gap-1 whitespace-nowrap ' + (failed ? 'text-danger' : running ? 'text-accent' : '')}>
      {state === 'output-error' ? <CircleAlert /> : state === 'output-denied' ? <CircleSlash />
        : running ? <LoaderCircle className="motion-safe:animate-spin" />
        : state === 'output-available' && <Check className="text-success" />}
      {status}
    </span>
    <ChevronDown className="motion-safe:transition-transform group-aria-expanded:rotate-180" />
  </>
}

// Format potentially large file contents only when this specific call is open.
const Details = memo(function Details({ call }: { call: Call }) {
  const { t } = useI18n()
  const input = call.input ?? ('rawInput' in call ? call.rawInput : undefined)
  const error = call.errorText ?? call.approval?.reason
  return <div className="grid min-w-0 grid-cols-1 gap-1.5 px-2.5 pt-1 pb-2.5 text-[12px] text-muted">
    {input === undefined && call.state === 'input-streaming' && <span>{t.toolStates[call.state]}…</span>}
    {input !== undefined && <><span>{t.toolInput}</span><pre className={output + ' text-body'}>{JSON.stringify(input, null, 2)}</pre></>}
    {error && <pre className={output + ' text-danger'}>{error}</pre>}
    {call.output !== undefined && <>
      <span className={toolState(call) === 'output-error' ? 'text-danger' : undefined}>{t.toolOutput}</span>
      <pre className={output + ' text-body'}>{JSON.stringify(call.output, null, 2)}</pre>
    </>}
  </div>
})

export const ToolRun = memo(function ToolRun({ calls, reveal }: {
  calls: Call[]; reveal: (button: HTMLButtonElement) => void
}) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState<number>()
  const latest = calls[calls.length - 1]
  const single = calls.length === 1
  const earlierIssues = calls.some((call, i) => {
    if (i === calls.length - 1) return false
    const status = toolState(call)
    return status === 'output-error' || status === 'output-denied'
  })
  return <div className={'rounded-lg ' + (expanded ? 'inset-ring inset-ring-line' : '')}>
    <button type="button" className={row + ' min-h-9 bg-surface'} aria-expanded={expanded} onClick={event => {
      if (!expanded) {
        reveal(event.currentTarget)
        if (single) setSelected(0)
      }
      setExpanded(!expanded)
    }}>
      <span className="flex shrink-0 items-center gap-1 border-r border-line pr-2 font-medium tabular-nums" title={t.toolCount(calls.length)}>
        <Layers />
        <span aria-hidden="true">{calls.length}</span>
        <span className="sr-only">{t.toolCount(calls.length)}</span>
      </span>
      {earlierIssues && <span title={t.toolIssues} className="flex text-danger"><CircleAlert /><span className="sr-only">{t.toolIssues}</span></span>}
      <Summary call={latest} />
    </button>
    {expanded && (single ? <Details call={latest} /> : <ol className="m-0 list-none px-1 py-1">
      {calls.map((call, index) => {
        const open = selected === index
        return <li key={index + ':' + call.toolCallId}>
          <button type="button" className={row + ' min-h-8 aria-expanded:bg-subtle'} aria-expanded={open} onClick={event => {
            if (!open) reveal(event.currentTarget)
            setSelected(open ? undefined : index)
          }}>
            <span className="w-4 shrink-0 text-center tabular-nums">{index + 1}</span>
            <Summary call={call} />
          </button>
          {open && <Details call={call} />}
        </li>
      })}
    </ol>)}
  </div>
})
