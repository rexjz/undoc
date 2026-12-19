import { useI18n } from './i18n'
import { useEffect, useMemo, useState } from 'react'
import { diffLines } from 'diff'
import { docs, request, type Change } from './api'
import { Alert, Loading, Modal, useTask } from './ui'

function Diff({ change }: { change: Change }) {
  const { t } = useI18n()
  const { before, after } = change
  const chunks = useMemo(() => diffLines(before ?? '', after ?? '', { timeout: 100, maxEditLength: 2000 }), [before, after])
  return <pre className="diff">{chunks ? chunks.map((chunk, index) =>
    <span key={index} className={chunk.added ? 'added' : chunk.removed ? 'removed' : ''}>
      {chunk.value.replace(/^(?=.+|\n)/gm, chunk.added ? '+ ' : chunk.removed ? '− ' : '  ')}
    </span>
  ) : <><span className="removed">{t.before}{'\n'}{before}</span><span className="added">{t.after}{'\n'}{after}</span></>}</pre>
}

export default function Review({ id, runId, summary, decide, close, connected }: {
  id: string; runId: string; summary: string; decide: (approved: boolean, paths?: string[]) => Promise<void>
  connected: boolean; close: () => void
}) {
  const { t } = useI18n()
  const [changes, setChanges] = useState<Change[]>()
  const [selected, setSelected] = useState<string[]>([])
  const [current, setCurrent] = useState(0)
  const task = useTask()
  function load() {
    return task.run(async () => {
      const result = await request<{ changes: Change[] }>(docs(id) + 'changes?runId=' + encodeURIComponent(runId))
      setChanges(result.changes)
      setSelected(result.changes.map(change => change.path))
    })
  }
  useEffect(() => { void load() }, [])
  const all = selected.length === changes?.length
  const disabled = !connected || task.pending
  return <Modal title={t.review} close={close} wide busy={task.pending}>
    <p className="muted">{summary}</p>
    <Alert error={task.error} />
    {!changes ? (task.pending ? <Loading /> : <button className="link" onClick={load}>{t.reload}</button>)
      : !changes.length ? <p>{t.resolved}</p> : <>
        <div className="review-files">{changes.map((change, index) =>
          <div className={index === current ? 'active' : ''} key={change.path}>
            <input type="checkbox" aria-label={t.select(change.path)} checked={selected.includes(change.path)}
              onChange={event => setSelected(event.target.checked ? [...selected, change.path] : selected.filter(path => path !== change.path))} />
            <button onClick={() => setCurrent(index)}>
              {change.before === null ? t.created : change.after === null ? t.deleted : t.modified} · {change.path}
            </button>
          </div>
        )}</div>
        <Diff change={changes[current]} />
        {!all && <Alert>{t.subset(selected.length, changes.length - selected.length)}</Alert>}
        {!connected && <Alert>{t.reconnecting}</Alert>}
        <div className="actions">
          <button className="secondary red" disabled={disabled} onClick={() => {
            if (confirm(t.rejectConfirm)) void task.run(() => decide(false))
          }}>{t.reject}</button>
          <button className="primary" disabled={disabled || !selected.length}
            onClick={() => task.run(() => decide(true, all ? undefined : selected))}>
            {all ? t.approve : t.approveSome}
          </button>
        </div>
      </>}
  </Modal>
}
