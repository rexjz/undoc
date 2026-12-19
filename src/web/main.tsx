import { useI18n, I18n, LanguageSwitch, usePageTitle } from './i18n'
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail } from 'lucide-react'
import { cache, confirmSession, readCache, request, type Space, type User } from './api'
import { Alert, Brand, Field, IconButton, InputForm, Loading, useTask } from './ui'
import { Boundary, handlePreloadError } from './recovery'
import { Appearance } from './Appearance'
import { center, label, link, muted, primary, secondary } from './classes'
import './theme.css'
import './base.css'
import './prose.css'
import './editor.css'

const Workspace = lazy(() => import('./Workspace'))

function Welcome({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  usePageTitle(t.appTitle)
  return <main className="flex min-h-dvh flex-col bg-surface">
    <header className="flex h-[78px] items-center justify-between px-[5vw]"><Brand /><LanguageSwitch /></header>
    <div className="m-auto w-[min(354px,100%-48px)] pt-6 pb-[10vh] [&>h1]:text-[31px] [&>h1]:leading-tight [&>h1]:tracking-tight [&>form]:mt-6">
      {children}
      <div className="mx-auto mt-5 w-fit max-w-full"><Appearance /></div>
    </div>
  </main>
}

const accountSwitch = 'mt-4 text-center text-muted wrap-anywhere [&>button]:ml-1'

function Auth({ success, expired }: { success: (user: User) => void; expired: boolean }) {
  const { t, locale } = useI18n()
  const [register, setRegister] = useState(false)
  const [visible, show] = useState(false)
  const task = useTask()
  const title = register ? t.createAccount : t.login
  return <Welcome>
    <h1>{register ? t.join : t.welcome}</h1>
    <p className={muted}>{register ? t.signUpNote : expired ? t.expired : t.signInNote}</p>
    <form className="flex flex-col gap-4" onSubmit={e => {
      e.preventDefault()
      const data = Object.fromEntries(new FormData(e.currentTarget))
      if (register) data.locale = locale
      void task.run(async () => {
        const { user } = await request<{ user: User }>(register ? '/api/register' : '/api/login', 'POST', data)
        // Registration already succeeded even if this browser can't keep a session.
        if (register) setRegister(false)
        success(await confirmSession(user))
      })
    }}>
      <label className={label}>{t.email}<Field><Mail /><input required name="email" type="email" placeholder={t.enterEmail} autoComplete="email" /></Field></label>
      <label className={label}>{t.password}<Field><LockKeyhole /><input required name="password" type={visible ? 'text' : 'password'}
        autoComplete={register ? 'new-password' : 'current-password'} placeholder={register ? t.passwordLength : t.enterPassword} minLength={register ? 8 : undefined} />
        <IconButton className="-mr-2" title={visible ? t.hidePassword : t.showPassword} onClick={() => show(!visible)}>{visible ? <EyeOff /> : <Eye />}</IconButton>
      </Field></label>
      {register && <label className={label}>{t.invitation}<Field><LockKeyhole /><input name="registrationCode" type="password" autoComplete="off" placeholder={t.optionalCode} /></Field></label>}
      <Alert error={task.error} />
      <button className={primary} disabled={task.pending}>{task.pending ? t.wait : title}<ArrowRight /></button>
    </form>
    <div className={accountSwitch}>{register ? t.hasAccount : t.noAccount}
      <button className={link} disabled={task.pending} onClick={() => {
        setRegister(!register); task.setError(''); show(false)
      }}>{register ? t.goLogin : t.register}</button>
    </div>
  </Welcome>
}

function Spaces({ user, logout }: { user: User; logout: () => Promise<void> }) {
  const { t } = useI18n()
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
    if (!name) throw new Error('Enter a space name.')
    const { space } = await request<{ space: Space }>('/api/spaces', 'POST', { name })
    setSpaces(list => [...(list ?? []), space])
    select(space)
  }
  if (!spaces) return task.error ? <div className={center}><Alert error={task.error} /><button className={secondary} onClick={load}>{t.reload}</button></div> : <Loading />
  const space = spaces.find(s => s.id === id) ?? spaces[0]
  if (!space) return <Welcome>
    <h1>{t.firstSpace}</h1>
    <p className={muted}>{t.firstSpaceNote}</p>
    <InputForm label={t.spaceName} value={t.personal} submit={t.enterSpace} action={create} />
    <Alert error={task.error} />
    <div className={accountSwitch}>{user.email} <button className={link} onClick={() => task.run(logout)}>{t.logout}</button></div>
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
  return <I18n key={user?.id ?? 'guest'} user={user}>
    <Boundary><Screen {...{ user, expired, setUser, setExpired, task, load }} /></Boundary>
  </I18n>
}

function Screen({ user, expired, setUser, setExpired, task, load }: {
  user?: User | null; expired: boolean; setUser: (user: User | null) => void; setExpired: (value: boolean) => void
  task: ReturnType<typeof useTask>; load: () => Promise<void>
}) {
  const { t } = useI18n()
  if (user === undefined) return task.error ? <div className={center}><Brand /><Alert error={task.error} /><button className={secondary} onClick={load}>{t.retry}</button></div> : <Loading />
  if (!user) return <Auth success={setUser} expired={expired} />
  return <Spaces key={user.id} user={user} logout={async () => {
    await request('/api/logout', 'POST')
    setExpired(false)
    setUser(null)
  }} />
}

window.addEventListener('vite:preloadError', handlePreloadError)
createRoot(document.getElementById('root')!).render(<App />)
