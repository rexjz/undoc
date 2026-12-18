import { lazy, Suspense, useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { ProposalNotice } from './ProposalNotice'
import {
  Check, ChevronRight, CloudCheck, CloudOff, Download, FilePlus2, FolderPlus,
  LogOut, Menu, Plus, RefreshCw, Settings, Trash2, Users,
} from 'lucide-react'
import { base, basename, dateTime, docs, newPath, request, roleNames, type Space, type User } from './api'
import { Documents } from './documents'
import { Alert, IconButton, InputForm, Loading, Modal, useTask } from './ui'
import { Sidebar, type Panel } from './Sidebar'
import { History, Members, SearchFiles } from './Dialogs'
import { Markdown } from './Markdown'
import { Boundary, UpdateNotice } from './recovery'

const Editor = lazy(() => import('./Editor'))
const Assistant = lazy(() => import('./Assistant'))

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
  const writable = space.role !== 'viewer'
  const owner = space.role === 'owner'
  const [store] = useState(() => new Documents(space.id, user.id, writable))
  const state = useSyncExternalStore(store.subscribe, store.snapshot)
  const { file, files, dirty, saving, saveError, conflict, error, online, loading } = state
  const compact = useCompact()
  const [panel, setPanel] = useState<Panel>()
  const [left, showLeft] = useState(!compact)
  const [right, showRight] = useState(!compact && writable)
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
  useEffect(() => {
    document.title = (file ? basename(file.path) + ' · ' : '') + space.name + ' · UnDoc'
    return () => { document.title = 'UnDoc · 云端知识库' }
  }, [file?.path, space.name])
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
    if (uploading) throw new Error('请等待附件上传完成')
    if (!await store.save()) throw new Error('当前文档尚未保存，请先处理保存问题')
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
    if (panel === 'spaces') return <Modal title="切换空间" close={close} busy={task.pending}>
      <div className="rows">{spaces.map(item => <button key={item.id} className="row" onClick={() => task.run(async () => {
        if (item.id !== space.id) { await ensureSaved(); select(item) }
        close()
      })}>
        <span className="fill">{item.name}</span><small>{roleNames[item.role]}</small>{item.id === space.id && <Check />}
      </button>)}</div>
      <Alert>{task.error}</Alert>
      <div className="actions">
        <button className="secondary" onClick={() => setPanel('settings')}><Settings />空间设置</button>
        <button className="primary" onClick={() => setPanel('create')}><Plus />新建空间</button>
      </div>
    </Modal>
    if (panel === 'create') return <Modal title="新建空间" close={close}>
      <InputForm label="空间名称" placeholder="例如：研究笔记" submit="创建空间" action={async value => { await ensureSaved(); await create(value) }} />
    </Modal>
    if (panel === 'settings') return <Modal title="空间与账号设置" close={close} busy={task.pending}>
      <p className="muted">{space.name} · {roleNames[space.role]}</p>
      <div className="rows">
        <button className="row" onClick={() => setPanel('members')}><Users />空间成员</button>
        <button className="row" onClick={() => task.run(async () => {
          await ensureSaved()
          const link = document.createElement('a')
          link.href = docs(space.id) + 'export'
          link.download = ''
          link.click()
        })}><Download />导出空间文档</button>
        {owner && <button className="row red" onClick={() => setPanel('destroy')}><Trash2 />删除空间</button>}
        <button className="row" onClick={() => task.run(async () => { await ensureSaved(); await logout() })}>
          <LogOut />退出登录<small className="truncate">{user.email}</small>
        </button>
      </div>
      <Alert>{task.error}</Alert>
    </Modal>
    if (panel === 'destroy') return <Modal title="删除空间" close={close}>
      <InputForm label="输入空间名称以确认" submit="永久删除" danger
        hint={'将永久删除「' + space.name + '」中的全部文档、历史、附件和对话。此操作无法撤销。'}
        action={async value => {
          if (value !== space.name) throw new Error('空间名称不匹配')
          await ensureSaved()
          await request(base(space.id), 'DELETE')
          removed()
        }} />
    </Modal>
    if (panel === 'copy' && file) return <Modal title="保存本地副本" close={close}>
      <InputForm label="新文件路径" submit="另存为" value={file.path.replace(/(\.[^/.]+)?$/, ' - 副本$1')}
        hint="保留当前编辑内容，云端原文保持不变。" action={value => add(value, false, true)} />
    </Modal>
    if (panel === 'discard' && file) return <Modal title="放弃本地编辑？" close={close}>
      <p>未保存的内容将被移除，文档将重新从云端加载。</p>
      <div className="actions"><button className="secondary" onClick={close}>取消</button>
        <button className="danger" onClick={() => {
          store.reset()
          close()
          if (files?.some(f => f.path === file.path)) open(file.path)
          void store.refresh()
        }}>放弃本地编辑</button></div>
    </Modal>
    if (typeof panel !== 'object') return null
    if (panel.type === 'entry') {
      const { entry } = panel
      const folder = entry.path + '/'
      return <Modal title={basename(entry.path)} close={close} busy={task.pending}>
        <div className="rows">
          {entry.type === 'dir' && <>
            <button className="row" onClick={() => setPanel({ type: 'file', folder })}><FilePlus2 />在此新建文档</button>
            <button className="row" onClick={() => setPanel({ type: 'dir', folder })}><FolderPlus />在此新建文件夹</button>
          </>}
          <button className="row red" onClick={() => {
            if (!confirm('确认删除「' + entry.path + '」？')) return
            void task.run(async () => {
              await ensureSaved()
              const version = store.snapshot().file?.path === entry.path && dirty ? store.snapshot().file!.version : entry.version
              await request(docs(space.id) + 'file?path=' + encodeURIComponent(entry.path) + '&version=' + version, 'DELETE')
              if (entry.path === file?.path) store.reset()
              close()
              await store.refresh()
            })
          }}><Trash2 />删除{entry.type === 'dir' ? '文件夹' : '文档'}</button>
        </div>
        <Alert>{task.error}</Alert>
      </Modal>
    }
    const folder = panel.type === 'dir'
    return <Modal title={folder ? '新建文件夹' : '新建文档'} close={close}>
      <InputForm label={folder ? '文件夹路径' : '文件路径'} placeholder={folder ? '研究笔记' : '未命名.md'}
        hint={folder ? '用 / 分隔多层文件夹。' : '默认保存为 .md 文件，可用 / 指定文件夹。'}
        value={panel.folder} submit="创建" action={value => add(value, folder)} />
    </Modal>
  }

  const length = file?.content.replace(/\s/g, '').length ?? 0
  const markdown = file && /\.(md|markdown)$/i.test(file.path)
  return <main className="workspace">
    {compact && (left || right) && <button className="scrim" aria-label="返回文档" onClick={() => { hide(); showRight(false) }} />}
    {left && <Sidebar {...{ files, user, space, open, hide }} active={file?.path} modal={setPanel} />}
    <section className="document" inert={compact && (left || right)}>
      <header className="topbar">
        <IconButton title={left ? '收起导航' : '展开导航'} onClick={() => showLeft(!left)}><Menu /></IconButton>
        <div className="breadcrumb fill" title={file?.path ?? space.name}>
          {file?.path.includes('/') && <><span className="truncate">{file.path.slice(0, file.path.lastIndexOf('/')).replaceAll('/', '  /  ')}</span><ChevronRight /></>}
          <strong className="truncate">{file ? basename(file.path) : space.name}</strong>
        </div>
        {file && writable && <>
          <div className="saved" role="status">
            {!dirty && <CloudCheck />}
            {conflict ? '版本冲突' : saveError ? '保存失败' : saving ? '保存中…' : dirty ? '待保存' : '已保存'}
          </div>
          <div className="segments">
            <button aria-pressed={!preview} onClick={() => setPreview(false)}>编辑</button>
            <button aria-pressed={preview} title="预览 (Ctrl/⌘ Shift P)" onClick={() => setPreview(true)}>预览</button>
          </div>
        </>}
        {!right && writable && <IconButton title="打开 AI 助手" onClick={() => showRight(true)}><img src="/spark.svg" alt="" /></IconButton>}
      </header>
      <UpdateNotice dirty={!!dirty} save={store.save} />
      {owner && state.proposals?.length ? <Boundary fallback={<p className="notice">外部草稿加载失败，请稍后刷新。</p>}>
        <ProposalNotice id={space.id} proposals={state.proposals} refresh={store.refresh} />
      </Boundary> : null}
      {online === false && <div className="notice"><CloudOff />实时同步已断开，正在重连…</div>}
      {error && <div className="notice"><Alert>{error}</Alert><IconButton title="重试" onClick={store.refresh}><RefreshCw /></IconButton></div>}
      {(conflict || saveError) && <div className="notice" role="alert">
        <span className="fill">{conflict ? '云端文件已更改或删除。本地编辑已保留。' : saveError}</span>
        {!conflict && <button className="link" onClick={store.save}>重试</button>}
        <button className="link" onClick={() => setPanel('copy')}>另存为</button>
        <button className="link red" onClick={() => setPanel('discard')}>放弃本地编辑</button>
      </div>}
      {!files || loading ? <Loading /> : !file ? <div className="center empty">
        <img src="/paper.webp" alt="" />
        <h1>{files.some(f => f.type === 'file') ? '打开一篇文档' : '这里还没有文档'}</h1>
        <p>{writable ? '写下一段文字，或从文件目录中打开已有文档。' : '你拥有此空间的只读权限。'}</p>
        {writable && <button className="primary" onClick={() => setPanel({ type: 'file', folder: '' })}><Plus />新建文档</button>}
        {compact && <button className="link" onClick={() => showLeft(true)}>打开文件目录</button>}
      </div> : <>
        {writable && <div className="editor-wrap" hidden={preview}>
          <Boundary fallback={<>
            <p className="notice">编辑工具未加载，已切换至纯文本编辑。</p>
            <textarea className="plain-editor" aria-label="文档正文" value={file.content} onChange={event => store.edit(event.target.value)} />
          </>}>
            <Suspense fallback={<Loading />}><Editor key={file.path} file={file} id={space.id} edit={store.edit} uploading={setUploading} /></Suspense>
          </Boundary>
        </div>}
        {preview && <div className="preview" key={file.path}>
          {!file.content ? <p className="hint">文档内容为空</p> : markdown ? <Markdown content={file.content} path={file.path} open={open} /> : <pre>{file.content}</pre>}
        </div>}
        <footer>
          <span>{markdown ? 'Markdown' : file.path.split('.').at(-1)?.toUpperCase()}</span> · <span>{length.toLocaleString()} 字</span>
          {!!length && <span>·　约 {Math.ceil(length / 350)} 分钟阅读</span>}
          <span className="fill" />
          <span className="modified">最后修改于 {dateTime(file.mtimeMs)}</span>
          {writable && <span className="small-save">{conflict || saveError ? '未保存' : saving ? '保存中…' : dirty ? '待保存' : '已保存'}</span>}
          {!writable && '只读'}
        </footer>
      </>}
    </section>
    {writable && right && <aside className="assistant">
      <Boundary fallback={<div className="hint">助手加载失败。<button className="link" onClick={() => showRight(false)}>关闭助手</button></div>}>
        <Suspense fallback={<Loading />}><Assistant id={space.id} path={file?.path} revision={state.sessions}
          hide={() => showRight(false)} save={store.save} open={open} /></Suspense>
      </Boundary>
    </aside>}
    {panel && <div key={typeof panel === 'string' ? panel : panel.type}>{renderPanel()}</div>}
  </main>
}
