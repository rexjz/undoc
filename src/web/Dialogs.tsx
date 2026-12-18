import { useEffect, useState } from 'react'
import { Clock3, FileText, Search, UserMinus } from 'lucide-react'
import { base, dateTime, docs, message, request, roleNames, type Role, type Space } from './api'
import { Alert, IconButton, Loading, Modal, useTask } from './ui'

type Props = { space: Space; close: () => void }
type Member = { email: string; role: Role }

export function Members({ space, close }: Props) {
  const [list, setList] = useState<Member[]>()
  const task = useTask()
  const url = base(space.id) + '/members'
  const load = async () => setList((await request<{ members: Member[] }>(url)).members)
  useEffect(() => { void task.run(load) }, [])
  const owner = space.role === 'owner'
  return <Modal title="空间成员" close={close} busy={task.pending}>
    {owner && <form className="invite" onSubmit={e => {
      e.preventDefault()
      const form = e.currentTarget
      void task.run(async () => {
        await request(url, 'POST', Object.fromEntries(new FormData(form)))
        form.reset()
        await load()
      })
    }}>
      <input type="email" aria-label="成员邮箱" required placeholder="已注册的邮箱地址" name="email" />
      <select name="role" aria-label="成员权限"><option value="viewer">只读</option><option value="editor">可编辑</option></select>
      <button className="primary" disabled={task.pending}>添加</button>
    </form>}
    {owner && <p className="muted">重复添加可更改权限。编辑者可查看空间对话并使用 AI 助手。</p>}
    <Alert>{task.error}</Alert>
    <div className="rows">
      {list?.map(({ email, role }) => <div className="row" key={email}>
        <span className="fill">{email}</span><small>{roleNames[role]}</small>
        {owner && role !== 'owner' && <IconButton title={'移除 ' + email} disabled={task.pending} onClick={() => {
          if (confirm('移除成员 ' + email + '？')) void task.run(async () => {
            await request(url + '?email=' + encodeURIComponent(email), 'DELETE')
            await load()
          })
        }}><UserMinus /></IconButton>}
      </div>)}
    </div>
  </Modal>
}

type Commit = { id: string; createdAt: number; summary: string; author: string }
const labels: Record<string, string> = { Create: '新建', Update: '编辑', Delete: '删除', Restore: '恢复至' }
export function History({ space, close, restore }: Props & { restore: (id: string, head: string) => Promise<void> }) {
  const task = useTask()
  const [commits, setCommits] = useState<Commit[]>()
  const [more, setMore] = useState(false)
  function load(before?: string) {
    return task.run(async () => {
      const url = docs(space.id) + 'history' + (before ? '?before=' + encodeURIComponent(before) : '')
      const result = await request<{ commits: Commit[] }>(url)
      setCommits(current => before && current ? [...current, ...result.commits] : result.commits)
      setMore(result.commits.length === 100)
    })
  }
  useEffect(() => { void load() }, [])
  return <Modal title="版本历史" close={close} busy={task.pending}>
    <p className="muted">恢复将回退整个空间的文档。当前版本仍会保留在历史中。</p>
    <Alert>{task.error}</Alert>
    {task.error && <button className="link" onClick={() => load()}>刷新历史</button>}
    <div className="rows">
      {commits?.map((commit, index) => <div key={commit.id} className="row">
        <Clock3 />
        <div className="fill">{commit.author === 'human' ? commit.summary.replace(/^(Create|Update|Delete|Restore) /, (_, verb) => labels[verb] + ' ') : commit.summary}
          <small>{dateTime(commit.createdAt)} · {commit.author === 'agent' ? 'AI 助手' : '成员操作'}</small>
        </div>
        {!index ? <small>当前版本</small> : space.role !== 'viewer' &&
          <button className="secondary" disabled={task.pending} onClick={() => {
            if (confirm('将「' + space.name + '」中的所有文档恢复到 ' + dateTime(commit.createdAt) + '？')) {
              void task.run(() => restore(commit.id, commits[0].id))
            }
          }}>恢复</button>}
      </div>)}
      {commits?.length === 0 && <div className="hint">还没有文档记录</div>}
      {task.pending ? <Loading /> : more && <button className="link" onClick={() => load(commits?.at(-1)?.id)}>加载更多</button>}
    </div>
  </Modal>
}

type Hit = { path: string; snippet: string }
export function SearchFiles({ space, close, open }: Props & { open: (path: string) => void }) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<Hit[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    if (!query.trim()) return
    const timer = setTimeout(async () => {
      try {
        const result = await request<{ results: Hit[] }>(docs(space.id) + 'search?q=' + encodeURIComponent(query.trim()), 'GET', undefined, abort.signal)
        if (!abort.signal.aborted) setHits(result.results)
      } catch (e) { if (!abort.signal.aborted) setError(message(e)) }
    }, 180)
    return () => { clearTimeout(timer); abort.abort() }
  }, [query, space.id])
  return <Modal title="搜索文件" close={close}>
    <div className="field"><Search /><input aria-label="关键词" placeholder="搜索文件名和正文…" value={query}
      onChange={e => { setHits(undefined); setError(''); setQuery(e.target.value) }}
      onKeyDown={e => { if (!e.nativeEvent.isComposing && e.key === 'Enter' && hits?.[0]) open(hits[0].path) }} /></div>
    <Alert>{error}</Alert>
    <div className="rows">
      {!error && query.trim() && (!hits ? <Loading text="搜索中…" /> : !hits.length && <div className="hint">没有找到匹配的文档</div>)}
      {hits?.map(hit => <button className="row" key={hit.path} onClick={() => open(hit.path)}>
        <FileText /><span className="fill">{hit.path}<small>{hit.snippet}</small></span>
      </button>)}
    </div>
  </Modal>
}
