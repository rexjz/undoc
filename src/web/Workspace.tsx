import { Appearance } from './Appearance'
import type { ChatDraft } from './Assistant'
import { actions, danger, hint, link, menuItem, muted, notice, primary, rows, secondary, segment, segments, topbar } from './classes'
import { errorText } from './errors'
import { LanguageSwitch, useI18n, usePageTitle } from './i18n'
import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ProposalNotice } from './ProposalNotice'
import {
  Check, ChevronRight, CloudCheck, CloudOff, Download, FilePlus2, FolderPlus,
  LogOut, Menu, Plus, RefreshCw, Settings, Trash2, Users,
} from 'lucide-react'
import { base, basename, docs, newPath, request, type Space, type User } from './api'
import { Documents } from './documents'
import { Alert, IconButton, InputForm, Loading, Modal, Spark, useTask } from './ui'
import { Sidebar, type Panel } from './Sidebar'
import { History, Members, SearchFiles } from './Dialogs'
import { Markdown } from './Markdown'
import { Boundary, UpdateNotice } from './recovery'

const Editor = lazy(() => import('./Editor'))
const Assistant = lazy(() => import('./Assistant'))

const tab = segment + ' h-7 px-3 text-[13px] compact:h-10 narrow:px-2 tiny:px-1.5'

type Props = {
  space: Space; user: User; spaces: Space[]; create: (name: string) => Promise<void>
  select: (space: Space) => void; removed: () => void; logout: () => Promise<void>
}

function useCompact() {
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 1000px)').matches)
  useEffect(() => {
    const media = matchMedia('(max-width: 1000px)')
    const change = () => setCompact(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  return compact
}

export default function Workspace({ user, space, spaces, create, select, removed, logout }: Props) {
  const { t, locale, dateTime } = useI18n()
  const writable = space.role !== 'viewer'
  const owner = space.role === 'owner'
  const [store] = useState(() => new Documents(space.id, user.id, writable))
  const [drafts] = useState(() => new Map<string, ChatDraft>())
  const state = useSyncExternalStore(store.subscribe, store.snapshot)
  const { file, files, dirty, saving, saveError, conflict, error, online, loading } = state
  const compact = useCompact()
  const [panel, setPanel] = useState<Panel>()
  const [left, showLeft] = useState(!compact)
  const [right, showRight] = useState(!compact && writable)
  const navTrigger = useRef<HTMLButtonElement>(null)
  const assistantTrigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!compact || !(left || right)) return
    const trigger = left ? navTrigger : assistantTrigger
    document.querySelector<HTMLElement>(left ? 'nav' : 'aside')?.focus()
    return () => trigger.current?.focus()
  }, [compact, left, right])
  const [preview, setPreview] = useState(!writable)
  const [uploading, setUploading] = useState(false)
  const task = useTask()
  const close = () => { task.setError(''); setPanel(undefined) }
  const hide = useCallback(() => showLeft(false), [])
  const open = useCallback((path: string) => {
    if (uploading) return
    setPanel(undefined)
    if (compact) { showLeft(false); showRight(false) }
    void store.open(path)
  }, [store, compact, uploading])

  useEffect(store.connect, [store])
  useEffect(() => {
    showLeft(!compact)
    showRight(!compact && writable)
  }, [compact, writable])
  usePageTitle((file ? basename(file.path) + ' · ' : '') + space.name + ' · UnDoc')
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.isComposing || document.querySelector('dialog[open]')) return
      if (event.key === 'Escape' && compact) { showRight(false); showLeft(false) }
      if (!event.metaKey && !event.ctrlKey) return
      switch (event.key.toLowerCase()) {
        case 'k': event.preventDefault(); setPanel('search'); break
        case 's': event.preventDefault(); void store.save(); break
        case 'p':
          if (event.shiftKey && writable) { event.preventDefault(); setPreview(v => !v) }
          break
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [store, compact, writable])

  async function ensureSaved() {
    if (uploading) throw new Error('Wait for the attachment to finish uploading.')
    if (!await store.save()) throw new Error('Save the current document before continuing.')
  }
  async function add(path: string, folder: boolean, copy = false) {
    if (!copy) await ensureSaved()
    const dest = newPath(path, folder)
    await request(docs(space.id) + 'file', 'PUT', {
      path: dest, content: copy ? file?.content : '', version: 0, type: folder ? 'dir' : 'file',
    })
    if (copy) store.reset()
    close()
    if (!folder) { setPreview(false); open(dest) }
    void store.refresh()
  }

  function renderPanel() {
    if (!panel) return null
    const common = { close, space }
    if (panel === 'members') return <Members {...common} />
    if (panel === 'history') return <History {...common} restore={async (id, head) => {
      await ensureSaved()
      await request(docs(space.id) + 'restore', 'POST', { id, head })
      close()
      await store.refresh()
    }} />
    if (panel === 'search') return <SearchFiles {...common} open={open} />
    if (panel === 'spaces') return <Modal title={t.switchSpace} close={close} busy={task.pending}>
      <div className={rows}>{spaces.map(item => <button key={item.id} className={menuItem} onClick={() => task.run(async () => {
        if (item.id !== space.id) { await ensureSaved(); select(item) }
        close()
      })}>
        <span className="min-w-0 flex-1">{item.name}</span><small>{t[item.role]}</small>{item.id === space.id && <Check />}
      </button>)}</div>
      <Alert error={task.error} />
      <div className={actions}>
        <button className={secondary} onClick={() => setPanel('settings')}><Settings />{t.spaceSettings}</button>
        <button className={primary} onClick={() => setPanel('create')}><Plus />{t.newSpace}</button>
      </div>
    </Modal>
    if (panel === 'create') return <Modal title={t.newSpace} close={close}>
      <InputForm label={t.spaceName} placeholder={t.spaceExample} submit={t.createSpace} action={async value => { await ensureSaved(); await create(value) }} />
    </Modal>
    if (panel === 'settings') return <Modal title={t.settings} close={close} busy={task.pending}>
      <p className={muted}>{space.name} · {t[space.role]}</p>
      <h3 className="mt-4 mb-2 text-[14px]">{t.appearance}</h3>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
        <Appearance />
        <LanguageSwitch />
      </div>
      <div className={rows}>
        <button className={menuItem} onClick={() => setPanel('members')}><Users />{t.members}</button>
        <button className={menuItem} onClick={() => task.run(async () => {
          await ensureSaved()
          const link = document.createElement('a')
          link.href = docs(space.id) + 'export'
          link.download = ''
          link.click()
        })}><Download />{t.exportSpace}</button>
        {owner && <button className={menuItem + ' text-danger'} onClick={() => setPanel('destroy')}><Trash2 />{t.deleteSpace}</button>}
        <button className={menuItem} onClick={() => task.run(async () => { await ensureSaved(); await logout() })}>
          <LogOut />{t.logout}<small className="truncate">{user.email}</small>
        </button>
      </div>
      <Alert error={task.error} />
    </Modal>
    if (panel === 'destroy') return <Modal title={t.deleteSpace} close={close}>
      <InputForm label={t.confirmName} submit={t.deleteForever} danger
        hint={t.destroy(space.name)}
        action={async value => {
          if (value !== space.name) throw new Error('The space name does not match.')
          await ensureSaved()
          await request(base(space.id), 'DELETE')
          removed()
        }} />
    </Modal>
    if (panel === 'copy' && file) return <Modal title={t.copyLocal} close={close}>
      <InputForm label={t.newPath} submit={t.saveAs} value={file.path.replace(/(\.[^/.]+)?$/, t.suffix)}
        hint={t.copyNote} action={value => add(value, false, true)} />
    </Modal>
    if (panel === 'discard' && file) return <Modal title={t.discardTitle} close={close}>
      <p>{t.discardNote}</p>
      <div className={actions}><button className={secondary} onClick={close}>{t.cancel}</button>
        <button className={danger} onClick={() => {
          store.reset()
          close()
          if (files?.some(f => f.path === file.path)) open(file.path)
          void store.refresh()
        }}>{t.discard}</button></div>
    </Modal>
    if (typeof panel !== 'object') return null
    if (panel.type === 'entry') {
      const { entry } = panel
      const folder = entry.path + '/'
      return <Modal title={basename(entry.path)} close={close} busy={task.pending}>
        <div className={rows}>
          {entry.type === 'dir' && <>
            <button className={menuItem} onClick={() => setPanel({ type: 'file', folder })}><FilePlus2 />{t.fileHere}</button>
            <button className={menuItem} onClick={() => setPanel({ type: 'dir', folder })}><FolderPlus />{t.folderHere}</button>
          </>}
          <button className={menuItem + ' text-danger'} onClick={() => {
            if (!confirm(t.deleteEntry(entry.path))) return
            void task.run(async () => {
              await ensureSaved()
              const version = store.snapshot().file?.path === entry.path && dirty ? store.snapshot().file!.version : entry.version
              await request(docs(space.id) + 'file?path=' + encodeURIComponent(entry.path) + '&version=' + version, 'DELETE')
              if (entry.path === file?.path) store.reset()
              close()
              await store.refresh()
            })
          }}><Trash2 />{entry.type === 'dir' ? t.deleteFolder : t.deleteFile}</button>
        </div>
        <Alert error={task.error} />
      </Modal>
    }
    const folder = panel.type === 'dir'
    return <Modal title={folder ? t.newFolder : t.newFile} close={close}>
      <InputForm label={folder ? t.folderPath : t.filePath} placeholder={folder ? t.folderExample : t.fileExample}
        hint={folder ? t.folderHelp : t.fileHelp}
        value={panel.folder} submit={t.create} action={value => add(value, folder)} />
    </Modal>
  }

  const length = file?.content.replace(/\s/g, '').length ?? 0
  const markdown = file && /\.(md|markdown)$/i.test(file.path)
  return <main className="flex h-dvh overflow-hidden bg-canvas">
    {compact && (left || right) && <button className="fixed inset-0 z-10 rounded-none bg-veil" aria-label={t.back} onClick={() => { hide(); showRight(false) }} />}
    {left && <Sidebar {...{ files, user, space, open, hide }} active={file?.path} modal={setPanel} />}
    <section className="flex min-w-0 flex-1 flex-col overflow-hidden [container:doc_/_inline-size] [--gutter:clamp(24px,2.6vw,52px)] compact:[--gutter:clamp(18px,4vw,34px)]" inert={compact && (left || right)}>
      <header className={topbar + ' gap-3 px-4 narrow:gap-1.5 narrow:px-2 tiny:gap-0.5 tiny:px-1'}>
        <IconButton aria-expanded={left} ref={navTrigger} title={left ? t.hideNav : t.showNav} onClick={() => showLeft(!left)}><Menu /></IconButton>
        <div className="flex min-w-0 flex-1 items-center gap-2 text-muted narrow:gap-1 tiny:[&>:not(strong)]:hidden" title={file?.path ?? space.name}>
          {file?.path.includes('/') && <><span className="truncate">{file.path.slice(0, file.path.lastIndexOf('/')).replaceAll('/', '  /  ')}</span><ChevronRight /></>}
          <strong className="max-w-3/4 shrink-0 truncate font-medium text-ink only:max-w-full tiny:max-w-full">{file ? basename(file.path) : space.name}</strong>
        </div>
        {file && writable && <>
          <div className={'flex items-center gap-1.5 text-[12px] whitespace-nowrap narrow:hidden ' + (conflict || saveError ? 'text-danger' : 'text-muted')} role="status">
            {!dirty && !conflict && !saveError && <CloudCheck className="text-success" />}
            {conflict ? t.conflict : saveError ? t.saveFailed : saving ? t.saving : dirty ? t.pending : t.saved}
          </div>
          <div className={segments} data-view-switch>
            <button className={tab} aria-pressed={!preview} onClick={() => setPreview(false)}>{t.edit}</button>
            <button className={tab} aria-pressed={preview} title={t.previewKey} onClick={() => setPreview(true)}>{t.preview}</button>
          </div>
        </>}
        {!right && writable && <IconButton ref={assistantTrigger} title={t.openAssistant} onClick={() => showRight(true)}><Spark /></IconButton>}
      </header>
      <UpdateNotice dirty={!!dirty} save={store.save} />
      {owner && state.proposals?.length ? <Boundary fallback={<p className={notice}>{t.proposalError}</p>}>
        <ProposalNotice id={space.id} proposals={state.proposals} refresh={store.refresh} />
      </Boundary> : null}
      {online === false && <div className={notice}><CloudOff />{t.syncOffline}</div>}
      {error && <div className={notice}><Alert error={error} /><IconButton title={t.retry} onClick={store.refresh}><RefreshCw /></IconButton></div>}
      {(conflict || saveError) && <div className={notice} role="alert">
        <span className="min-w-0 flex-1">{conflict ? t.conflictNote : errorText(saveError!, locale)}</span>
        {!conflict && <button className={link} onClick={store.save}>{t.retry}</button>}
        <button className={link} onClick={() => setPanel('copy')}>{t.saveAs}</button>
        <button className="compact:min-h-10 text-danger hover:underline" onClick={() => setPanel('discard')}>{t.discard}</button>
      </div>}
      {!files || loading ? <Loading /> : !file ? <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-5 text-center">
        <FilePlus2 className="size-10 stroke-1 text-brand" />
        <h1 className="text-[24px]">{files.some(f => f.type === 'file') ? t.openFile : t.empty}</h1>
        <p className={muted}>{writable ? t.start : t.readOnlyNote}</p>
        {writable && <button className={primary} onClick={() => setPanel({ type: 'file', folder: '' })}><Plus />{t.newFile}</button>}
        {compact && <button className={link} onClick={() => showLeft(true)}>{t.openFiles}</button>}
      </div> : <>
        {writable && <div className="flex min-h-0 min-w-0 flex-1 flex-col" hidden={preview}>
          <Boundary fallback={<>
            <p className={notice}>{t.editorFallback}</p>
            <textarea className="flex-1 resize-none px-(--gutter) py-6 text-[16px] leading-[1.9]" aria-label={t.body} value={file.content} onChange={event => store.edit(event.target.value)} />
          </>}>
            <Suspense fallback={<Loading />}><Editor key={file.path} file={file} id={space.id} edit={store.edit} uploading={setUploading} /></Suspense>
          </Boundary>
        </div>}
        {preview && <div className="preview min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain" key={file.path}>
          {!file.content ? <p className={hint}>{t.emptyFile}</p> : markdown ? <Markdown content={file.content} path={file.path} open={open} /> : <pre>{file.content}</pre>}
        </div>}
        <footer className="flex min-h-9 flex-none items-center gap-3 border-t border-line px-5 text-[12px] text-muted tabular-nums narrow:gap-2 narrow:px-3 tiny:flex-wrap tiny:gap-1 tiny:py-1 phone:pb-[max(4px,env(safe-area-inset-bottom))]">
          <span className="max-w-1/3 truncate">{markdown ? 'Markdown' : file.path.split('.').at(-1)?.toUpperCase()}</span> · <span>{t.characters(length)}</span>
          {!!length && <span className="tiny:hidden">· {t.readTime(Math.ceil(length / 350))}</span>}
          <span className="min-w-0 flex-1" />
          <span className="narrow:hidden">{t.lastEdit(dateTime(file.mtimeMs))}</span>
          {writable && <span className="hidden narrow:block" role="status">{conflict || saveError ? t.unsaved : saving ? t.saving : dirty ? t.pending : t.saved}</span>}
          {!writable && t.readOnly}
        </footer>
      </>}
    </section>
    {writable && right && <aside tabIndex={-1} aria-label={t.assistant} className="flex w-[clamp(318px,29vw,480px)] min-w-0 flex-none flex-col overflow-auto border-l border-line bg-canvas compact:fixed compact:inset-y-0 compact:right-0 compact:z-20 compact:w-[min(100vw,430px)]">
      <Boundary fallback={<div className={hint}>{t.assistantError}<button className={link} onClick={() => showRight(false)}>{t.closeAssistant}</button></div>}>
        <Suspense fallback={<Loading />}><Assistant id={space.id} path={file?.path} revision={state.sessions} drafts={drafts}
          hide={() => showRight(false)} save={store.save} open={open} /></Suspense>
      </Boundary>
    </aside>}
    {panel && <div key={typeof panel === 'string' ? panel : panel.type}>{renderPanel()}</div>}
  </main>
}
