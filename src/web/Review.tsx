import { useEffect, useMemo, useState } from 'react'
import { diffLines } from 'diff'
import { docs, request, type Change } from './api'
import { Alert, Loading, Modal, useTask } from './ui'

function Diff({ change }: { change: Change }) {
  const { before, after } = change
  const chunks = useMemo(() => diffLines(before ?? '', after ?? '', { timeout: 100, maxEditLength: 2000 }), [before, after])
  return <pre className="diff">{chunks ? chunks.map((chunk, index) =>
    <span key={index} className={chunk.added ? 'added' : chunk.removed ? 'removed' : ''}>
      {chunk.value.replace(/^(?=.+|\n)/gm, chunk.added ? '+ ' : chunk.removed ? '− ' : '  ')}
    </span>
  ) : <><span className="removed">原文{'\n'}{before}</span><span className="added">修改后{'\n'}{after}</span></>}</pre>
}

export default function Review({ id, runId, summary, decide, close, connected }: {
  id: string; runId: string; summary: string; decide: (approved: boolean, paths?: string[]) => Promise<void>
  connected: boolean; close: () => void
}) {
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
  return <Modal title="审阅草稿" close={close} wide busy={task.pending}>
    <p className="muted">{summary}</p>
    <Alert>{task.error}</Alert>
    {!changes ? (task.pending ? <Loading /> : <button className="link" onClick={load}>重新加载</button>)
      : !changes.length ? <p>此草稿已处理。</p> : <>
        <div className="review-files">{changes.map((change, index) =>
          <div className={index === current ? 'active' : ''} key={change.path}>
            <input type="checkbox" aria-label={'选择 ' + change.path} checked={selected.includes(change.path)}
              onChange={event => setSelected(event.target.checked ? [...selected, change.path] : selected.filter(path => path !== change.path))} />
            <button onClick={() => setCurrent(index)}>
              {change.before === null ? '新建' : change.after === null ? '删除' : '修改'} · {change.path}
            </button>
          </div>
        )}</div>
        <Diff change={changes[current]} />
        {!all && <Alert>仅合并选中的 {selected.length} 个文件，其余 {changes.length - selected.length} 个草稿将被丢弃。</Alert>}
        {!connected && <Alert>正在重新连接，请稍候…</Alert>}
        <div className="actions">
          <button className="secondary red" disabled={disabled} onClick={() => {
            if (confirm('拒绝并丢弃本次所有草稿？')) void task.run(() => decide(false))
          }}>全部拒绝</button>
          <button className="primary" disabled={disabled || !selected.length}
            onClick={() => task.run(() => decide(true, all ? undefined : selected))}>
            {all ? '批准合并' : '合并选中并丢弃其余'}
          </button>
        </div>
      </>}
  </Modal>
}
