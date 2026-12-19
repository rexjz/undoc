import { errorText } from './errors'
import { useI18n } from './i18n'
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { LoaderCircle, X } from 'lucide-react'
import { message } from './api'

export function Brand() {
  return <div className="brand"><img src="/undoc.svg" alt="" />UnDoc</div>
}

export function IconButton({ title, className = '', ...props }: ComponentProps<'button'> & { title: string }) {
  return <button type="button" className={'icon ' + className} title={title} aria-label={title} {...props} />
}

export function Loading({ text }: { text?: string }) {
  const { t } = useI18n()
  return <div className="loading" role="status"><LoaderCircle className="spin" />{text ?? t.loading}</div>
}

export function Alert({ children, error }: { children?: ReactNode, error?: string }) {
  const { locale } = useI18n()
  if (error) children = errorText(error, locale)
  return children ? <p className="error" role="alert">{children}</p> : null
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
  return <dialog ref={ref} aria-labelledby={id} className={wide ? 'wide' : ''}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}
    onClick={event => { if (event.target === ref.current && !busy) close() }}>
    <section>
      <header><h2 id={id}>{title}</h2><IconButton title={t.close} onClick={close} disabled={busy}><X /></IconButton></header>
      {children}
    </section>
  </dialog>
}

export function InputForm({ label, hint, value = '', placeholder, submit, action, danger }: {
  label: string; hint?: ReactNode; value?: string; placeholder?: string; submit: string
  action: (value: string) => Promise<void>; danger?: boolean
}) {
  const { t } = useI18n()
  const task = useTask()
  return <form onSubmit={event => {
    event.preventDefault()
    const input = String(new FormData(event.currentTarget).get('input')).trim()
    void task.run(() => action(input))
  }}>
    {hint && <div className="muted">{hint}</div>}
    <label>{label}<input name="input" required defaultValue={value} placeholder={placeholder}
      autoComplete="off" onFocus={e => {
        const input = e.currentTarget
        if (value.endsWith('/')) input.setSelectionRange(value.length, value.length)
        else input.select()
      }} /></label>
    <Alert error={task.error} />
    <button disabled={task.pending} className={danger ? 'danger' : 'primary'}>{task.pending ? t.working : submit}</button>
  </form>
}
