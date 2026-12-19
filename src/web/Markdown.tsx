import { useI18n } from './i18n'
import { memo, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy, ImageOff } from 'lucide-react'
import { IconButton } from './ui'
import { dirname } from './api'

function Code({ children }: { children?: ReactNode }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  return <div className="code">
    <IconButton title={copied ? t.copied : t.copyCode} onClick={async e => {
      const text = e.currentTarget.nextElementSibling?.textContent
      if (!text) return
      try {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      } catch { window.prompt(t.copyPrompt, text) }
    }}>{copied ? <Check /> : <Copy />}</IconButton>
    <pre>{children}</pre>
  </div>
}

const plugins = [remarkGfm]

export const Markdown = memo(function Markdown({ content, path = '', open }: {
  content: string; path?: string; open?: (path: string) => void
}) {
  const { t } = useI18n()
  return <article className="prose">
    <ReactMarkdown remarkPlugins={plugins} components={{
      pre: Code,
      table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
      a: ({ children, href, title }) => {
        const internal = href && !/^(?:[a-z]+:|\/|#)/i.test(href)
        if (internal && open) return <a title={title} href={href} onClick={event => {
          event.preventDefault()
          try {
            const parts = dirname(path).split('/').map(encodeURIComponent).join('/')
            const url = new URL('/' + parts + href, location.origin)
            open(decodeURIComponent(url.pathname.slice(1)))
          } catch { open(href) }
        }}>{children}</a>
        return <a href={href} title={title} target="_blank" rel="noreferrer noopener">{children}</a>
      },
      img: ({ src, alt }) => typeof src === 'string' && /^\/api\/spaces\/[^/]+\/assets\//.test(src)
        ? <img loading="lazy" src={src} alt={alt} />
        : <a className="external-image" href={typeof src === 'string' ? src : undefined}
            target="_blank" rel="noreferrer noopener"><ImageOff />{alt || t.externalImage}</a>,
    }}>{content}</ReactMarkdown>
  </article>
})
