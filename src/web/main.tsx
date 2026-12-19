import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail } from 'lucide-react'
import { cache, confirmSession, readCache, request, type Space, type User } from './api'
import { Alert, Brand, IconButton, InputForm, Loading, useTask } from './ui'
import { Boundary, handlePreloadError } from './recovery'
import './styles.css'
import './panels.css'

const Workspace = lazy(() => import('./Workspace'))

function Welcome({ children }: { children: ReactNode }) {
  return <main className="welcome">
    <Brand />
    <div className="welcome-art">
      <img src="/paper.webp" alt="" />
      <h2>让想法落在纸上</h2>
      <p>用 Markdown 记录，与 AI 一起整理知识。</p>
    </div>
    <div className="welcome-area"><div>{children}</div></div>
  </main>
}

function Auth({ success, expired }: { success: (user: User) => void; expired: boolean }) {
  const [register, setRegister] = useState(false)
  const [visible, show] = useState(false)
  const task = useTask()
  const title = register ? '创建账号' : '登录'
  return <Welcome>
    <h1>{register ? '加入 UnDoc' : '欢迎回来'}</h1>
    <p className="muted">{register ? '创建账号，开启你的知识空间。' : expired ? '登录已过期，请重新登录。' : '登录 UnDoc，继续你的创作。'}</p>
    <form onSubmit={e => {
      e.preventDefault()
      const data = Object.fromEntries(new FormData(e.currentTarget))
      void task.run(async () => {
        const { user } = await request<{ user: User }>(register ? '/api/register' : '/api/login', 'POST', data)
        // Registration already succeeded even if this browser can't keep a session.
        if (register) setRegister(false)
        success(await confirmSession(user))
      })
    }}>
      <label>邮箱<div className="field"><Mail /><input required name="email" type="email" placeholder="请输入邮箱地址" autoComplete="email" /></div></label>
      <label>密码<div className="field"><LockKeyhole /><input required name="password" type={visible ? 'text' : 'password'}
        autoComplete={register ? 'new-password' : 'current-password'} placeholder={register ? '至少 8 位字符' : '请输入密码'} minLength={register ? 8 : undefined} />
        <IconButton title={visible ? '隐藏密码' : '显示密码'} onClick={() => show(!visible)}>{visible ? <EyeOff /> : <Eye />}</IconButton>
      </div></label>
      {register && <label>邀请码<div className="field"><LockKeyhole /><input name="registrationCode" type="password" autoComplete="off" placeholder="开放注册时可留空" /></div></label>}
      <Alert>{task.error}</Alert>
      <button className="primary" disabled={task.pending}>{task.pending ? '请稍候…' : title}<ArrowRight /></button>
    </form>
    <div className="auth-switch">{register ? '已有账号？' : '还没有账号？'}
      <button className="link" disabled={task.pending} onClick={() => {
        setRegister(!register); task.setError(''); show(false)
      }}>{register ? '去登录' : '立即注册'}</button>
    </div>
  </Welcome>
}

function Spaces({ user, logout }: { user: User; logout: () => Promise<void> }) {
  const key = 'space:' + user.id
  const [spaces, setSpaces] = useState<Space[]>()
  const [id, setId] = useState(() => readCache(key))
  const task = useTask()
  const load = () => task.run(async () => {
    const result = await request<{ spaces: Space[] }>('/api/spaces')
    setSpaces(result.spaces)
  })
  useEffect(() => {
    void load()
    function refresh() { if (!document.hidden) void load() }
    window.addEventListener('undoc:access', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('undoc:access', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  function select(space: Space) {
    setId(space.id)
    cache(key, space.id)
  }
  async function create(name: string) {
    if (!name) throw new Error('请输入空间名称')
    const { space } = await request<{ space: Space }>('/api/spaces', 'POST', { name })
    setSpaces(list => [...(list ?? []), space])
    select(space)
  }
  if (!spaces) return task.error ? <div className="center"><Alert>{task.error}</Alert><button className="secondary" onClick={load}>重新加载</button></div> : <Loading />
  const space = spaces.find(s => s.id === id) ?? spaces[0]
  if (!space) return <Welcome>
    <h1>创建知识空间</h1>
    <p className="muted">每个空间都有独立的文档、成员和对话。</p>
    <InputForm label="空间名称" value="个人空间" submit="创建并进入" action={create} />
    <Alert>{task.error}</Alert>
    <div className="auth-switch">{user.email} <button className="link" onClick={() => task.run(logout)}>退出登录</button></div>
  </Welcome>
  return <Suspense fallback={<Loading />}>
    <Workspace key={space.id + space.role} {...{ user, spaces, space, create, select, logout }}
      removed={() => setSpaces(list => list?.filter(s => s.id !== space.id))} />
  </Suspense>
}

function App() {
  const [user, setUser] = useState<User | null>()
  const [expired, setExpired] = useState(false)
  const task = useTask()
  const load = () => task.run(async () => { setUser((await request<{ user: User | null }>('/api/me')).user) })
  useEffect(() => {
    void load()
    function expire() { setExpired(true); setUser(null) }
    window.addEventListener('undoc:expired', expire)
    return () => window.removeEventListener('undoc:expired', expire)
  }, [])
  if (user === undefined) return task.error ? <div className="center"><Brand /><Alert>{task.error}</Alert><button className="secondary" onClick={load}>重试</button></div> : <Loading />
  if (!user) return <Auth success={setUser} expired={expired} />
  return <Spaces key={user.id} user={user} logout={async () => {
    await request('/api/logout', 'POST')
    setExpired(false)
    setUser(null)
  }} />
}

window.addEventListener('vite:preloadError', handlePreloadError)
createRoot(document.getElementById('root')!).render(<Boundary><App /></Boundary>)
