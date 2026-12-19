import { center, link, muted, notice, primary } from './classes'
import { Brand } from './ui'
import { useI18n } from './i18n'
import { Component, useSyncExternalStore, type ReactNode } from 'react'
import { cache, readCache } from './api'

const retryKey = 'preload-retry'
const listeners = new Set<() => void>()
let failed = false

export function claimReload(clean: boolean, online: boolean, now: number) {
  if (!clean || !online || now - Number(readCache(retryKey)) <= 120_000) return false
  cache(retryKey, String(now))
  // No session storage means no safe way to break a reload loop.
  return readCache(retryKey) === String(now)
}

// Vite dispatches this before the lazy import rejects. Let the rejection
// reach its nearest boundary so sibling panes and drafts stay mounted.
export function handlePreloadError() {
  if (failed) return
  failed = true
  const clean = window.dispatchEvent(new Event('undoc:before-refresh', { cancelable: true }))
  if (claimReload(clean, navigator.onLine, Date.now())) {
    location.reload()
    return
  }
  listeners.forEach(fn => fn())
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function UpdateNotice({ dirty, save }: { dirty: boolean; save: () => Promise<boolean> }) {
  const { t } = useI18n()
  const visible = useSyncExternalStore(subscribe, () => failed)
  if (!visible) return null
  return <div className={notice} role="alert">
    <span className="min-w-0 flex-1">{t.reloadNote(dirty)}</span>
    <button className={link} onClick={async () => { if (await save()) location.reload() }}>
      {dirty ? t.saveRefresh : t.refresh}
    </button>
  </div>
}

export class Boundary extends Component<{ children: ReactNode; fallback?: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return this.props.fallback ?? <Failed />
  }
}

function Failed() {
  const { t } = useI18n()
  return <main className={center}>
    <Brand />
    <h2>{t.workspaceError}</h2>
    <p className={muted}>{t.networkHelp}</p>
    <button className={primary} onClick={() => location.reload()}>{t.refresh}</button>
  </main>
}
