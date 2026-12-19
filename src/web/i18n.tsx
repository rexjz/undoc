import { link, notice } from './classes'
import { request, type User } from './api'
import { errorText } from './errors'
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { Languages } from 'lucide-react'
import { guestLocale, type Locale, type SessionLocale } from '../locale'
import { messages } from './messages'

type LanguageState = {
  locale: Locale
  pending: boolean
  change: (next: Locale) => void
}
const Context = createContext<LanguageState | null>(null)

// The provider is keyed only by account, never by locale.
export function I18n({ children, user }: { children: ReactNode; user?: User | null }) {
  const [locale, setLocale] = useState<Locale>(user ? user.profile?.locale ?? 'zh-CN' : guestLocale)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  useLayoutEffect(() => {
    document.documentElement.lang = locale
  }, [locale])
  async function change(next: Locale) {
    if (pending) return
    setLocale(next)
    if (!user) return
    setFailure('')
    setPending(true)
    try {
      const result = await request<{ user: User }>('/api/profile', 'PATCH', { userId: user.id, locale: next })
      setLocale(result.user.profile.locale)
    } catch (e) {
      setLocale(locale)
      setFailure(e instanceof Error && e.message === 'Account changed'
        ? errorText(e.message, locale) : messages[locale].languageFailed)
    } finally { setPending(false) }
  }
  return <Context.Provider value={{ locale, change, pending }}>
    {children}
    {failure && <div role="alert" className={notice + ' fixed inset-x-[5vw] top-3 z-10 mx-auto w-fit rounded-md shadow-md'}>{failure}
      <button className={link} onClick={() => setFailure('')}>{messages[locale].dismiss}</button>
    </div>}
  </Context.Provider>
}

export function usePageTitle(title: string) {
  useLayoutEffect(() => {
    document.title = title
    return () => { document.title = 'UnDoc' }
  }, [title])
}

export function useI18n() {
  const { locale, change, pending } = useContext(Context)!
  const t = messages[locale]
  const dateTime = (ms: number) => new Date(ms).toLocaleString(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
  const language = (value: SessionLocale) => value === 'legacy' ? t.legacy : value === 'zh-CN' ? t.zhName
    : value === 'en' ? t.enName : t.unbound
  return { t, locale, change, dateTime, language, pending }
}

export function LanguageSwitch() {
  const { t, locale, change, pending } = useI18n()
  const next = locale === 'en' ? 'zh-CN' : 'en'
  const name = next === 'en' ? messages.en.enName : messages['zh-CN'].zhName
  return <button type="button" className="min-h-9 self-center gap-1.5 rounded-md px-2 text-secondary enabled:hover:bg-hover compact:min-h-11" disabled={pending} title={t.language}
    aria-label={t.language + ' · ' + name} onClick={() => change(next)}>
    <Languages /><span lang={next}>{name}</span>
  </button>
}
