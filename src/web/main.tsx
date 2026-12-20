import { useI18n, I18n, LanguageSwitch, usePageTitle } from './i18n'
import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, ChevronRight, Eye, EyeOff, LockKeyhole, Mail } from 'lucide-react'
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

const optTools = 'bash rg jq awk sed diff sqlite3 qjs micropython tcc typst'

function Welcome({ lead, children }: { lead?: ReactNode; children: ReactNode }) {
  const { t } = useI18n()
  usePageTitle(t.appTitle)
  return <main className="flex min-h-dvh flex-col bg-surface">
    <header className="flex h-[72px] flex-none items-center justify-between px-[5vw]"><Brand /><LanguageSwitch /></header>
    {lead ? (
      <div className="m-auto grid w-[min(904px,100%-32px)] grid-cols-1 items-center gap-6 pt-2 pb-10 min-[880px]:grid-cols-[minmax(0,1.22fr)_360px] min-[880px]:gap-12 min-[880px]:pt-4 min-[880px]:pb-[9vh]">
        <div className="mx-auto w-full max-w-[440px] min-w-0 min-[880px]:mx-0 min-[880px]:max-w-none">{lead}</div>
        <div className="mx-auto w-full max-w-[400px] min-w-0 min-[880px]:mx-0 min-[880px]:max-w-none">
          {children}
          <div className="mx-auto mt-5 w-fit max-w-full"><Appearance /></div>
        </div>
      </div>
    ) : (
      <div className="m-auto w-[min(354px,100%-32px)] pt-6 pb-[10vh] [&>h1]:text-[28px] [&>h1]:leading-tight [&>h1]:tracking-tight [&>form]:mt-6">
        {children}
        <div className="mx-auto mt-5 w-fit max-w-full"><Appearance /></div>
      </div>
    )}
  </main>
}

function BrandLead() {
  const { t, locale } = useI18n()
  const headingId = useId()
  return <section aria-labelledby={headingId} className="min-w-0">
    <div className="flex flex-wrap items-center gap-2 font-mono text-[11.5px] tracking-wide text-muted">
      <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-brand" />
      <span>undoc.sh</span>
      <span aria-hidden="true">·</span>
      <span className="text-accent font-medium">{t.demoBadge}</span>
    </div>
    <h1 id={headingId} className={'mt-2.5 text-[26px] leading-[1.26] font-bold text-ink wrap-anywhere compact:text-[22px] phone:text-[20px] ' +
      (locale === 'en' ? 'tracking-[-0.025em]' : '')}>
      {t.headline}
    </h1>
    <p className="mt-2.5 text-[14px] leading-[1.6] text-secondary wrap-anywhere phone:text-[13.5px]">{t.tagline}</p>
    <div className="mt-4 rounded-lg border border-line border-l-2 border-l-brand bg-canvas px-3.5 py-3 phone:px-3 phone:py-2.5">
      <dl aria-label={t.specLabel} className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 font-mono text-[11.5px] leading-[1.55] text-secondary">
        <dt className="text-muted select-none">mount</dt>
        <dd className="m-0 min-w-0 wrap-anywhere">
          <span className="font-semibold text-accent">9p</span> {t.specMountTarget}
        </dd>
        <dt className="text-muted select-none">boot</dt>
        <dd className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
          <span className="whitespace-nowrap font-semibold text-accent">unkernel.wasm</span>
          {t.specBootTokens.map(token => <span key={token} className="whitespace-nowrap"><span aria-hidden="true" className="mr-1.5 text-muted">·</span>{token}</span>)}
        </dd>
      </dl>
      <details className="group mt-2.5 border-t border-line pt-2">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-sm py-0.5 text-[12px] font-medium text-muted select-none hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 wrap-anywhere">{t.specSummary}</span>
          <ChevronRight aria-hidden="true" className="size-3.5 flex-none text-muted transition-transform duration-150 motion-reduce:transition-none group-open:rotate-90" />
        </summary>
        <div className="mt-2 space-y-2 text-[12px] leading-[1.55]">
          <p className="rounded-md bg-subtle px-2.5 py-1.5 font-mono text-[11px] leading-[1.6] text-body wrap-anywhere">
            <span className="font-semibold text-accent">/opt/bin</span> (ro · R2): {optTools}
          </p>
          <p className="text-muted wrap-anywhere">{t.specBoundaryNote}</p>
        </div>
      </details>
    </div>
  </section>
}

const accountSwitch = 'mt-4 text-center text-[13px] text-muted wrap-anywhere [&>button]:ml-1'

function Auth({ success, expired }: { success: (user: User) => void; expired: boolean }) {
  const { t, locale } = useI18n()
  const [register, setRegister] = useState(false)
  const [visible, show] = useState(false)
  const formHeadingId = useId()
  const task = useTask()
  const title = register ? t.createAccount : t.login
  return <Welcome lead={<BrandLead />}>
    <section aria-labelledby={formHeadingId} className="w-full rounded-xl border border-line bg-raised p-5 shadow-[0_1px_2px_var(--shadow)] phone:p-4">
      <h2 id={formHeadingId} className="text-[18px] leading-snug font-semibold tracking-tight text-ink">{register ? t.join : t.welcome}</h2>
      <p className={'mt-1 text-[13px] wrap-anywhere ' + (!register && expired ? 'text-danger' : 'text-muted')}
        role={!register && expired ? 'status' : undefined}>
        {register ? t.signUpNote : expired ? t.expired : t.signInNote}
      </p>
      <form className="mt-4 flex flex-col gap-3.5" onSubmit={e => {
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
    </section>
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
