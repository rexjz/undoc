export type User = { id: string; email: string }
export type Role = 'owner' | 'editor' | 'viewer'
export type Space = { id: string; name: string; role: Role }
export type Entry = { path: string; type: 'file' | 'dir'; version: number; mtimeMs: number }
export type DocumentFile = Entry & { content: string }
export type Change = { path: string; runId: string; baseVersion: number; before: string | null; after: string | null }
export const roleNames = { owner: '所有者', editor: '编辑者', viewer: '只读成员' }
export const base = (id: string) => '/api/spaces/' + encodeURIComponent(id)
export const docs = (id: string) => base(id) + '/docs/'
export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const dirname = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
export const dateTime = (ms: number) => new Date(ms).toLocaleString('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})
const errors: Record<string, string> = {
  'Invalid email address': '请输入有效的邮箱地址',
  'Too many attempts. Try again in a minute.': '尝试次数过多，请在一分钟后重试',
  'Invalid email or password': '邮箱或密码不正确',
  'Password must contain 8 to 1024 characters': '密码长度应为 8 至 1024 个字符',
  'Registration code required or invalid': '请输入有效的邀请码',
  'Email is already registered': '此邮箱已注册，请直接登录',
  'Invalid space name': '请输入有效的空间名称，最多 120 个字符',
  'Cannot change space ownership': '无法修改空间所有者的权限',
  'Registered user not found': '未找到此邮箱对应的账号，请先注册',
  'Space not found': '空间不存在或你已失去访问权限',
  'Invalid attachment name': '附件名称无效，最多 200 个字符',
  'Empty attachment': '无法上传空附件',
  'Upload permission revoked': '已失去上传权限',
  'Request too large': '上传内容过大，单个附件上限为 10 MiB',
  'File exceeds 512 KiB': '文档大小不能超过 512 KiB',
  'Invalid path component or path too long': '文件路径无效或过长',
  'File version changed': '文件已存在或版本已更改，请检查文件路径',
  'A parent path is a file': '上级路径中存在同名文件',
  'Directory is not empty': '请先移除文件夹中的内容',
  'File not found': '未找到文档',
  'History changed. Refresh before restoring.': '版本历史已更新，请刷新后再恢复',
  'Finish the current conversation or review before switching or sending a new message.': '请先完成当前对话或审阅草稿',
  'Invalid conversation': '对话名称过长或无效',
  'Service unavailable': '服务暂不可用，请稍后重试',
  'Forbidden': '无权访问此内容',
  'Editor access required': '此操作需要编辑权限',
  'Owner access required': '此操作需要空间所有者权限',
}
export const message = (e: unknown) => e instanceof Error ? errors[e.message] ?? e.message : '操作失败，请重试'

export class ApiError extends Error {
  constructor(readonly status: number, detail: string) { super(detail) }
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
    throw new ApiError(0, '网络连接失败，请检查网络后重试')
  }
  const result = await res.json().catch(() => null) as { error?: string } | null
  if (!res.ok || !result) {
    if (res.status === 401 && !['/api/login', '/api/register'].includes(url)) {
      window.dispatchEvent(new Event('undoc:expired'))
    }
    throw new ApiError(res.status, result?.error || '无法完成请求（' + res.status + '）')
  }
  return result as T
}

// A successful login POST alone doesn't tell us whether the browser accepted
// the session cookie. Retry only the read, never a login or registration.
export async function confirmSession(expected: User) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { user } = await request<{ user: User | null }>('/api/me')
    if (user?.id === expected.id) return user
    if (user) throw new Error('当前浏览器已登录其他账号。请刷新页面，或在无痕窗口中登录。')
    if (!attempt) await new Promise(resolve => setTimeout(resolve, 400))
  }
  throw new Error('账号验证通过，但浏览器未保持登录。请允许本站使用 Cookie，或在系统浏览器中打开本站后登录。')
}

export function attachment(url: string, file: File) {
  const label = file.name.replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&')
  return (file.type.startsWith('image/') ? '!' : '') + '[' + label + '](<' + url.replace(/>/g, '%3E') + '>)'
}

export function newPath(value: string, folder: boolean) {
  const path = value.trim().normalize()
  if (!path || path.includes('\\') || path.split('/').some(p => !p.trim() || p === '.' || p === '..')) {
    throw new Error('请输入有效的相对路径，使用 / 分隔文件夹')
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
