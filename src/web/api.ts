import type { Locale } from '../locale'
import { loginErrors } from './errors'

export type User = { id: string; email: string; profile: { locale: Locale } }
export type Role = 'owner' | 'editor' | 'viewer'
export type Space = { id: string; name: string; role: Role }
export type Entry = { path: string; type: 'file' | 'dir'; version: number; mtimeMs: number }
export type DocumentFile = Entry & { content: string }
export type Change = { path: string; runId: string; baseVersion: number; before: string | null; after: string | null }
export const base = (id: string) => '/api/spaces/' + encodeURIComponent(id)
export const docs = (id: string) => base(id) + '/docs/'
export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const dirname = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
export const message = (e: unknown) => e instanceof Error ? e.message : 'Unknown error'

export class ApiError extends Error {
  constructor(readonly status: number, detail: string) { super(detail) }
}

// Bound the caller even when the underlying work ignores abort (e.g. a
// shared autosave). A suspended tab may deliver a response before its timer.
export async function withDeadline<T>(work: (signal: AbortSignal) => Promise<T>, ms = 15_000): Promise<T> {
  const controller = new AbortController()
  const end = Date.now() + ms
  const timeout = new Error('Request timed out.')
  let timer: ReturnType<typeof setTimeout>
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(timeout)
      controller.abort()
    }, ms)
  })
  try {
    const result = await Promise.race([work(controller.signal), limit])
    if (Date.now() >= end) throw timeout
    return result
  } finally { clearTimeout(timer!) }
}

export async function request<T>(url: string, method = 'GET', data?: unknown, signal?: AbortSignal): Promise<T> {
  const file = data instanceof File
  let res: Response
  try {
    res = await fetch(url, {
      method, signal, cache: 'no-store', credentials: 'same-origin',
      headers: file || !data ? undefined : { 'Content-Type': 'application/json' },
      body: file ? data : JSON.stringify(data),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ApiError(0, 'Network error')
  }
  const result = await res.json().catch(() => null) as { error?: string } | null
  if (!res.ok || !result) {
    if (res.status === 401 && !['/api/login', '/api/register'].includes(url)) {
      window.dispatchEvent(new Event('undoc:expired'))
    }
    throw new ApiError(res.status, result?.error || 'HTTP ' + res.status)
  }
  return result as T
}

// A successful login POST alone doesn't tell us whether the browser accepted
// the session cookie. Retry only the read, never a login or registration.
export async function confirmSession(expected: Pick<User, 'id'>) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { user } = await request<{ user: User | null }>('/api/me')
    if (user?.id === expected.id) return user
    if (user) throw new Error(loginErrors.account)
    if (!attempt) await new Promise(resolve => setTimeout(resolve, 400))
  }
  throw new Error(loginErrors.cookie)
}

export function attachment(url: string, file: File) {
  const label = file.name.replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&')
  return (file.type.startsWith('image/') ? '!' : '') + '[' + label + '](<' + url.replace(/>/g, '%3E') + '>)'
}

export function newPath(value: string, folder: boolean) {
  const path = value.trim().normalize()
  if (!path || path.includes('\\') || path.split('/').some(p => !p.trim() || p === '.' || p === '..')) {
    throw new Error('Enter a valid relative path using / between folders.')
  }
  return folder || basename(path).includes('.') ? path : path + '.md'
}

export function readCache(key: string) {
  try { return sessionStorage.getItem('undoc:' + key) } catch { return null }
}
export function cache(key: string, value: string | null) {
  try {
    if (value == null) sessionStorage.removeItem('undoc:' + key)
    else sessionStorage.setItem('undoc:' + key, value)
  } catch { /* beforeunload still protects edits if private storage is full */ }
}
