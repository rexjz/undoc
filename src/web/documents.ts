import { ApiError, cache, docs, message, readCache, request, withDeadline, type DocumentFile, type Entry } from './api'

interface State {
  proposals?: { runId: string; path: string }[]
  files?: Entry[]
  file?: DocumentFile
  loading?: string
  error?: string
  saveError?: string
  saving?: boolean
  conflict?: boolean
  dirty?: boolean
  online?: boolean
  sessions: number
}

// Keep the compare-and-swap version with the text it describes, even across
// React renders, slow saves and document socket invalidations.
export class Documents {
  private state: State = { sessions: 0 }
  private listeners = new Set<() => void>()
  private loadSequence = 0
  private treeSequence = 0
  private saving?: Promise<boolean>
  private timer?: number
  private readonly url: string
  private readonly key: string
  private recovery?: DocumentFile

  constructor(id: string, user: string, readonly writable: boolean) {
    this.url = docs(id)
    this.key = user + ':' + id
    const draft = readCache(this.key + ':draft')
    if (writable && draft) {
      try { this.recovery = JSON.parse(draft) } catch { /* ignore unreadable cache */ }
    }
  }

  snapshot = () => this.state
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  private update(fields: Partial<State>) {
    this.state = { ...this.state, ...fields }
    this.listeners.forEach(fn => fn())
  }

  connect = () => {
    let closed = false
    let socket: WebSocket
    let retry: number
    let delay = 750
    const start = () => {
      const url = new URL(this.url + 'ws', location.href)
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      socket = new WebSocket(url)
      socket.onopen = () => {
        if (closed) return
        delay = 750
        this.update({ online: true, sessions: this.state.sessions + 1 })
        void this.refresh()
      }
      socket.onmessage = event => {
        if (closed) return
        let type
        try { type = JSON.parse(event.data).type } catch { return }
        if (type === 'docs-changed') void this.refresh()
        if (type === 'sessions-changed') this.update({ sessions: this.state.sessions + 1 })
      }
      socket.onclose = event => {
        if (closed) return
        this.update({ online: false })
        if (event.code === 1008 || event.reason === 'Space deleted') {
          window.dispatchEvent(new Event('undoc:access'))
        }
        retry = window.setTimeout(start, delay)
        delay = Math.min(20000, delay * 2)
      }
    }
    const unload = (event: BeforeUnloadEvent) => {
      if (this.state.dirty) { event.preventDefault(); event.returnValue = true }
    }
    const checkDraft = (event: Event) => {
      if (this.state.dirty || this.recovery) event.preventDefault()
    }
    const resume = () => {
      if (document.hidden) return
      if (socket.readyState === WebSocket.CLOSED) { clearTimeout(retry); start() }
      void this.refresh()
      if (this.state.saveError && !this.state.conflict) void this.save()
    }
    start()
    void this.refresh()
    window.addEventListener('beforeunload', unload)
    window.addEventListener('undoc:before-refresh', checkDraft)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      closed = true
      clearTimeout(retry)
      clearTimeout(this.timer)
      socket.close()
      window.removeEventListener('beforeunload', unload)
      window.removeEventListener('undoc:before-refresh', checkDraft)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }

  refresh = async () => {
    const sequence = ++this.treeSequence
    try {
      const { files, proposals } = await request<{ files: Entry[]; proposals?: State['proposals'] }>(this.url + 'tree')
      if (this.treeSequence !== sequence) return
      const { files: previous, file, loading, saving, dirty } = this.state
      this.update({ files, proposals, error: undefined })
      if (loading || saving) return
      if (!previous && this.recovery) {
        const draft = this.recovery
        this.recovery = undefined
        const remote = files.find(f => f.path === draft.path)
        this.update({ file: draft, dirty: true, conflict: remote?.version !== draft.version })
        if (!this.state.conflict) void this.save()
      } else if (!file && !previous?.some(f => f.type === 'file')) {
        const path = readCache(this.key)
        const initial = files.find(f => f.path === path && f.type === 'file') ?? files.find(f => f.type === 'file')
        if (initial) await this.open(initial.path)
      } else if (file) {
        const remote = files.find(f => f.path === file.path && f.type === 'file')
        if (remote?.version === file.version) return
        if (dirty) this.update({ conflict: true })
        else if (!remote) this.reset()
        else await this.open(file.path)
      }
    } catch (error) {
      if (sequence === this.treeSequence) this.update({ error: message(error) })
    }
  }

  open = async (path: string) => {
    if (this.state.dirty && !await this.save()) return false
    const treeAtOpen = this.state.files
    const sequence = ++this.loadSequence
    this.update({ loading: path, error: undefined })
    try {
      const file = await request<DocumentFile>(this.url + 'file?path=' + encodeURIComponent(path))
      if (sequence !== this.loadSequence || this.state.dirty) return false
      cache(this.key, file.path)
      this.update({ file, loading: undefined, conflict: false, saveError: undefined })
      if (treeAtOpen !== this.state.files) void this.refresh()
      return true
    } catch (e) {
      if (sequence === this.loadSequence) this.update({ loading: undefined, error: message(e) })
      return false
    }
  }

  reset = () => {
    ++this.loadSequence
    cache(this.key + ':draft', null)
    cache(this.key, null)
    this.update({ dirty: false, file: undefined, loading: undefined, conflict: false, saveError: undefined })
  }

  edit = (content: string) => {
    if (!this.state.file || !this.writable || this.state.loading) return
    const file = { ...this.state.file, content }
    cache(this.key + ':draft', JSON.stringify(file))
    this.update({ file, dirty: true, saveError: undefined })
    clearTimeout(this.timer)
    this.timer = window.setTimeout(this.save, 750)
  }

  save = (): Promise<boolean> => {
    clearTimeout(this.timer)
    if (this.saving) return this.saving
    if (!this.state.dirty || !this.state.file) return Promise.resolve(true)
    if (this.state.conflict) return Promise.resolve(false)
    this.saving = this.flush().finally(() => {
      this.saving = undefined
      this.update({ saving: false })
      void this.refresh()
    })
    return this.saving
  }

  private async flush() {
    this.update({ saving: true, saveError: undefined })
    while (this.state.dirty && this.state.file) {
      const file = this.state.file
      try {
        const { path, content, version } = file
        const saved = await withDeadline(signal =>
          request<DocumentFile>(this.url + 'file', 'PUT', { path, content, version }, signal), 20_000)
        // Input received while awaiting the response belongs to the next version.
        const dirty = this.state.file.content !== content
        const current = dirty ? { ...saved, content: this.state.file.content } : saved
        cache(this.key + ':draft', dirty ? JSON.stringify(current) : null)
        this.update({ file: current, dirty })
      } catch (e) {
        const conflict = e instanceof ApiError && (e.status === 409 || e.status === 404)
        this.update({ conflict, saveError: message(e) })
        return false
      }
    }
    return true
  }
}
