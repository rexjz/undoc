import { field, hint, link, menuItem, muted, primary, row, rows, secondary } from './classes'
import { useI18n } from './i18n'
import { useEffect, useState } from 'react'
import { Clock3, FileText, Search, UserMinus } from 'lucide-react'
import { base, docs, message, request, type Role, type Space } from './api'
import { Alert, Field, IconButton, Loading, Modal, useTask } from './ui'

type Props = { space: Space; close: () => void }
type Member = { email: string; role: Role }

export function Members({ space, close }: Props) {
  const { t } = useI18n()
  const [list, setList] = useState<Member[]>()
  const task = useTask()
  const url = base(space.id) + '/members'
  const load = async () => setList((await request<{ members: Member[] }>(url)).members)
  useEffect(() => { void task.run(load) }, [])
  const owner = space.role === 'owner'
  return <Modal title={t.members} close={close} busy={task.pending}>
    {owner && <form className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2 phone:grid-cols-2" onSubmit={e => {
      e.preventDefault()
      const form = e.currentTarget
      void task.run(async () => {
        await request(url, 'POST', Object.fromEntries(new FormData(form)))
        form.reset()
        await load()
      })
    }}>
      <input className={field + ' phone:col-span-full'} type="email" aria-label={t.memberEmail} required placeholder={t.registeredEmail} name="email" />
      <select className={field} name="role" aria-label={t.role}><option value="viewer">{t.readOnly}</option><option value="editor">{t.canEdit}</option></select>
      <button className={primary} disabled={task.pending}>{t.add}</button>
    </form>}
    {owner && <p className={muted}>{t.memberHelp}</p>}
    <Alert error={task.error} />
    <div className={rows}>
      {list?.map(({ email, role }) => <div className={row} key={email}>
        <span className="min-w-0 flex-1">{email}</span><small>{t[role]}</small>
        {owner && role !== 'owner' && <IconButton title={t.remove(email)} disabled={task.pending} onClick={() => {
          if (confirm(t.removeMember(email))) void task.run(async () => {
            await request(url + '?email=' + encodeURIComponent(email), 'DELETE')
            await load()
          })
        }}><UserMinus /></IconButton>}
      </div>)}
    </div>
  </Modal>
}

type Commit = { id: string; createdAt: number; summary: string; author: string }
export function History({ space, close, restore }: Props & { restore: (id: string, head: string) => Promise<void> }) {
  const { t, dateTime } = useI18n()
  const task = useTask()
  const labels: Record<string, string> = { Create: t.created, Update: t.edit, Delete: t.deleted, Restore: t.restoreTo }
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
  return <Modal title={t.history} close={close} busy={task.pending}>
    <p className={muted}>{t.restoreHelp}</p>
    <Alert error={task.error} />
    {task.error && <button className={link} onClick={() => load()}>{t.refreshHistory}</button>}
    <div className={rows}>
      {commits?.map((commit, index) => <div key={commit.id} className={row}>
        <Clock3 />
        <div className="min-w-0 flex-1">{commit.author === 'human' ? commit.summary.replace(/^(Create|Update|Delete|Restore) /, (_, verb) => labels[verb] + ' ') : commit.summary}
          <small>{dateTime(commit.createdAt)} · {commit.author === 'agent' ? t.assistant : t.human}</small>
        </div>
        {!index ? <small>{t.current}</small> : space.role !== 'viewer' &&
          <button className={secondary} disabled={task.pending} onClick={() => {
            if (confirm(t.restoreSpace(space.name, dateTime(commit.createdAt)))) {
              void task.run(() => restore(commit.id, commits[0].id))
            }
          }}>{t.restore}</button>}
      </div>)}
      {commits?.length === 0 && <div className={hint}>{t.noHistory}</div>}
      {task.pending ? <Loading /> : more && <button className={link} onClick={() => load(commits?.at(-1)?.id)}>{t.more}</button>}
    </div>
  </Modal>
}

type Hit = { path: string; snippet: string }
export function SearchFiles({ space, close, open }: Props & { open: (path: string) => void }) {
  const { t } = useI18n()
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
  return <Modal title={t.search} close={close}>
    <Field><Search /><input aria-label={t.keyword} placeholder={t.searchHelp} value={query}
      onChange={e => { setHits(undefined); setError(''); setQuery(e.target.value) }}
      onKeyDown={e => { if (!e.nativeEvent.isComposing && e.key === 'Enter' && hits?.[0]) open(hits[0].path) }} /></Field>
    <Alert error={error} />
    <div className={rows}>
      {!error && query.trim() && (!hits ? <Loading text={t.searching} /> : !hits.length && <div className={hint}>{t.noMatch}</div>)}
      {hits?.map(hit => <button className={menuItem} key={hit.path} onClick={() => open(hit.path)}>
        <FileText /><span className="min-w-0 flex-1">{hit.path}<small>{hit.snippet}</small></span>
      </button>)}
    </div>
  </Modal>
}
