import { useSyncExternalStore } from 'react'

type Appearance = { theme: 'ember' | 'fjord'; mode: 'light' | 'dark' | 'system' }

// The head script has already validated the local values. Only appearance
// controls subscribe to both fields. The editor needs just the resolved mode.
const root = document.documentElement
const system = matchMedia('(prefers-color-scheme: dark)')
let current: Appearance = {
  theme: root.dataset.theme as Appearance['theme'] ?? 'ember',
  mode: root.dataset.preference as Appearance['mode'] ?? 'light',
}
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function apply() {
  root.dataset.theme = current.theme
  root.dataset.preference = current.mode
  root.dataset.mode = current.mode === 'system' ? (system.matches ? 'dark' : 'light') : current.mode
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) meta.content = getComputedStyle(root).getPropertyValue('--canvas').trim()
  listeners.forEach(notify => notify())
}

export function updateAppearance(change: Partial<Appearance>) {
  current = { ...current, ...change }
  try { localStorage.setItem('undoc:appearance', JSON.stringify(current)) } catch { /* session only */ }
  apply()
}

system.addEventListener('change', () => { if (current.mode === 'system') apply() })
apply()

export const useAppearance = () => useSyncExternalStore(subscribe, () => current)
export const useDarkMode = () => useSyncExternalStore(subscribe, () => root.dataset.mode === 'dark')
