import { errorText } from './errors'
import { useI18n } from './i18n'
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { LoaderCircle, X } from 'lucide-react'
import { danger as destructive, field, label as fieldLabel, muted, primary } from './classes'
import { message } from './api'

export function Brand() {
  return <div className="flex items-center gap-2 text-[22px] font-bold tracking-[-1px]">
    <svg aria-hidden="true" viewBox="0 0 32 34" className="h-[25px] w-[23px] fill-ink">
      <path d="M1 3l9-2v24H1z" className="fill-brand" />
      <path d="M1 3l9 5v15l6 4 6-4V8l9-7v24l-9 7H10l-9-7z" />
      <path d="M10 23v9l6-5zm12 0v9l-6-5z" className="fill-brand" />
      <path d="M10 32l6-5 6 5z" />
    </svg>
    UnDoc
  </div>
}

export function Spark() {
  return <svg aria-hidden="true" viewBox="0 0 160 150" className="size-5 fill-brand">
    <path d="M4 76L66 51 88 4 74 98z" />
    <path className="fill-accent" d="M88 4l20 55 48 13-58 18-35 46 1-38z" />
    <path d="M88 4l20 55-44 39z" />
  </svg>
}

export function IconButton({ title, className = '', solid, ...props }: ComponentProps<'button'> & {
  title: string; solid?: boolean
}) {
  const style = solid
    ? 'size-10 bg-action text-on-action enabled:hover:bg-action-hover focus-visible:outline-on-action focus-visible:-outline-offset-4'
    : 'size-8 text-secondary enabled:hover:bg-hover'
  return <button type="button" className={style + ' compact:size-11 ' + className} title={title} aria-label={title} {...props} />
}

export function Field({ children }: { children: ReactNode }) {
  return <div className={field + ' flex items-center gap-2 [&>svg]:text-muted [&>input]:h-full [&>input]:flex-1 [&>input]:outline-none'}>
    {children}
  </div>
}

export function Loading({ text }: { text?: string }) {
  const { t } = useI18n()
  return <div className="flex flex-1 items-center justify-center gap-3 p-6 text-muted [#root>&]:h-dvh" role="status"><LoaderCircle className="motion-safe:animate-spin" />{text ?? t.loading}</div>
}

export function Alert({ children, error }: { children?: ReactNode, error?: string }) {
  const { locale } = useI18n()
  if (error) children = errorText(error, locale)
  return children ? <p className="my-1 text-danger wrap-anywhere" role="alert">{children}</p> : null
}

export function useTask() {
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const lock = useRef(false)
  async function run(action: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setError('')
    setPending(true)
    try { await action() }
    catch (e) { setError(message(e)) }
    finally { setPending(false); lock.current = false }
  }
  return { error, setError, pending, run }
}

export function Modal({ title, children, close, wide = false, busy = false }: {
  title: string; children: ReactNode; close: () => void; wide?: boolean; busy?: boolean
}) {
  const { t } = useI18n()
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLElement>('input:not([type="checkbox"]), textarea')?.focus()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-labelledby={id} className={'max-h-[90dvh] max-w-none overflow-auto rounded-xl border-0 bg-canvas p-0 text-ink shadow-[0_12px_56px_var(--shadow)] backdrop:bg-veil ' +
    (wide ? 'w-[min(940px,95vw)]' : 'w-[min(490px,92vw)]')}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}
    onClick={event => { if (event.target === ref.current && !busy) close() }}>
    <section className="wrap-anywhere">
      <header className="sticky top-0 z-10 flex min-h-14 items-center justify-between gap-3 border-b border-line bg-canvas pr-3 pl-5">
        <h2 className="text-[17px] leading-snug tracking-tight" id={id}>{title}</h2>
        <IconButton title={t.close} onClick={close} disabled={busy}><X /></IconButton>
      </header>
      <div className="p-5 phone:p-4">{children}</div>
    </section>
  </dialog>
}

export function InputForm({ label, hint, value = '', placeholder, submit, action, danger }: {
  label: string; hint?: ReactNode; value?: string; placeholder?: string; submit: string
  action: (value: string) => Promise<void>; danger?: boolean
}) {
  const { t } = useI18n()
  const task = useTask()
  return <form className="flex flex-col gap-4" onSubmit={event => {
    event.preventDefault()
    const input = String(new FormData(event.currentTarget).get('input')).trim()
    void task.run(() => action(input))
  }}>
    {hint && <div className={muted}>{hint}</div>}
    <label className={fieldLabel}>{label}<input className={field} name="input" required defaultValue={value} placeholder={placeholder}
      autoComplete="off" onFocus={e => {
        const input = e.currentTarget
        if (value.endsWith('/')) input.setSelectionRange(value.length, value.length)
        else input.select()
      }} /></label>
    <Alert error={task.error} />
    <button disabled={task.pending} className={danger ? destructive : primary}>{task.pending ? t.working : submit}</button>
  </form>
}
