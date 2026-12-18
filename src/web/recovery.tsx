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
  const visible = useSyncExternalStore(subscribe, () => failed)
  if (!visible) return null
  return <div className="notice" role="alert">
    <span className="fill">部分功能未能加载。{dirty ? '请保存当前文档后刷新。' : '请刷新页面以加载最新版本。'}</span>
    <button className="link" onClick={async () => { if (await save()) location.reload() }}>
      {dirty ? '保存并刷新' : '刷新页面'}
    </button>
  </div>
}

export class Boundary extends Component<{ children: ReactNode; fallback?: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return this.props.fallback ?? <main className="center">
      <img width="40" src="/undoc.svg" alt="UnDoc" />
      <h2>无法加载工作区</h2>
      <p className="muted">请检查网络连接，或刷新页面以获取最新版本。</p>
      <button className="primary" onClick={() => location.reload()}>刷新页面</button>
    </main>
  }
}
