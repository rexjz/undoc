import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { useDarkMode } from './appearanceStore'
import { notice } from './classes'
import { useI18n } from './i18n'
import { useMemo, useRef, useState, type ComponentType } from 'react'
import CodeMirror, { Decoration, EditorState, EditorView, keymap, type ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { Bold, Code, Heading2, Italic, Link2, List, ListChecks, Paperclip, Quote, X } from 'lucide-react'
import { attachment, base, request, type DocumentFile } from './api'
import { Alert, IconButton, useTask } from './ui'

type Format = [ComponentType, string, string, string?, string?]
function localizedFormats(t: ReturnType<typeof useI18n>['t']): Format[] {
  return [
    [Heading2, t.heading, '## '],
    [Bold, t.bold, '**', '**'],
    [Italic, t.italic, '*', '*'],
    [Quote, t.quote, '> '],
    [List, t.bullet, '- '],
    [ListChecks, t.tasks, '- [ ] '],
    [Code, t.code, '`', '`'],
    [Link2, t.link, '[', '](https://)', t.linkText],
  ]
}
function format(view: EditorView, [, , before, after = '', fallback = '']: Format) {
  const { from, to } = view.state.selection.main
  const start = after ? from : view.state.doc.lineAt(from).from
  const selected = view.state.sliceDoc(start, to) || fallback
  const replacement = after ? before + selected + after : before + selected.replace(/\n/g, '\n' + before)
  view.dispatch({
    changes: { from: start, to, insert: replacement },
    selection: { anchor: start + before.length, head: start + replacement.length - after.length },
    scrollIntoView: true,
  })
  view.focus()
  return true
}
// @uiw reconfigures extensions on the existing view. Palette changes use
// CSS variables alone, so neither typing nor switching colors rebuilds them.
const lightTheme = EditorView.theme({}, { dark: false })
const darkTheme = EditorView.theme({}, { dark: true })
const highlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.heading, tags.link, tags.url, tags.processingInstruction], color: 'var(--accent)' },
  { tag: [tags.keyword, tags.bool, tags.number, tags.atom], color: 'var(--keyword)' },
  { tag: [tags.string, tags.monospace], color: 'var(--string)' },
  { tag: tags.function(tags.variableName), color: 'var(--function)' },
  { tag: [tags.comment, tags.quote, tags.meta], color: 'var(--muted)' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, textDecoration: 'underline' },
]))

function editorExtensions(t: ReturnType<typeof useI18n>['t'], formats: Format[], md: boolean) {
  return [
    ...(md ? [markdown(), headings, highlighting] : []),
    EditorState.phrases.of(t.editorPhrases),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': t.body, spellcheck: 'false', role: 'textbox', 'aria-multiline': 'true' }),
    keymap.of([
      { key: 'Mod-b', run: view => format(view, formats[1]) },
      { key: 'Mod-i', run: view => format(view, formats[2]) },
    ]),
  ]
}
// Keep heading markers editable, and leave fenced code alone.
const headings = EditorView.decorations.compute(['doc'], state => {
  const lines = []
  let position = 0
  let fence = ''
  for (const text of state.doc.iterLines()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence) && text.trim() === marker) fence = ''
    } else if (!fence) {
      const level = /^ {0,3}(#{1,6})\s/.exec(text)?.[1].length
      if (level) lines.push(Decoration.line({ class: 'heading level-' + level }).range(position))
    }
    position += text.length + 1
  }
  return Decoration.set(lines)
})
const setup = {
  lineNumbers: false, foldGutter: false, highlightActiveLine: false,
  highlightActiveLineGutter: false, autocompletion: false, closeBrackets: false,
}

export default function Editor({ file, id, edit, uploading }: {
  file: DocumentFile; id: string; edit: (text: string) => void; uploading: (busy: boolean) => void
}) {
  const { t } = useI18n()
  const dark = useDarkMode()
  const ref = useRef<ReactCodeMirrorRef>(null)
  const picker = useRef<HTMLInputElement>(null)
  const task = useTask()
  const [hover, setHover] = useState(false)
  const isMarkdown = /\.(md|markdown|mdx)$/i.test(file.path)
  const formats = useMemo(() => localizedFormats(t), [t])
  const extensions = useMemo(() => editorExtensions(t, formats, isMarkdown), [t, formats, isMarkdown])
  function upload(file: File) {
    void task.run(async () => {
      uploading(true)
      try {
        const { url } = await request<{ url: string }>(base(id) + '/assets?name=' + encodeURIComponent(file.name), 'POST', file)
        const view = ref.current?.view
        if (!view) return
        // Never replace the user's selection after an asynchronous upload.
        const from = view.state.selection.main.to
        const insert = isMarkdown ? attachment(url, file) : url
        view.dispatch({ changes: { from, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true })
        view.focus()
      } finally { uploading(false) }
    })
  }
  return <div className={'flex min-h-0 min-w-0 flex-1 flex-col' + (hover ? ' outline-2 outline-dashed -outline-offset-4 outline-focus' : '')}
    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setHover(true) } }}
    onDragLeave={() => setHover(false)}
    onDropCapture={e => {
      setHover(false)
      if (e.dataTransfer.files[0]) {
        e.preventDefault()
        e.stopPropagation()
        upload(e.dataTransfer.files[0])
      }
    }}
    onPasteCapture={e => {
      if (e.clipboardData.files[0]) {
        e.preventDefault()
        e.stopPropagation()
        upload(e.clipboardData.files[0])
      }
    }}>
    <div className="flex flex-none items-center gap-1 overflow-x-auto border-b border-line px-3 py-1 [scrollbar-width:none] tiny:gap-0 tiny:px-1 tiny:[&>button]:min-w-8 tiny:[&>button]:flex-1" role="toolbar" aria-label={t.toolbar}>
      {isMarkdown && formats.map(([Icon, title], i) => <IconButton key={i} title={title} onClick={() => {
        if (ref.current?.view) format(ref.current.view, formats[i])
      }}><Icon /></IconButton>)}
      <input type="file" hidden ref={picker} onChange={e => {
        if (e.target.files?.[0]) upload(e.target.files[0])
        e.target.value = ''
      }} />
      <IconButton title={t.upload} disabled={task.pending} onClick={() => picker.current?.click()}><Paperclip /></IconButton>
      {task.pending && <small>{t.uploading}</small>}
    </div>
    {task.error && <div className={notice}><Alert error={task.error} /><IconButton title={t.close} onClick={() => task.setError('')}><X /></IconButton></div>}
    <CodeMirror ref={ref} value={file.content} onChange={edit} height="100%" className="editor min-h-0 min-w-0 flex-1" theme={dark ? darkTheme : lightTheme}
      extensions={extensions} basicSetup={setup} indentWithTab={false}
      autoFocus={!file.content} placeholder={isMarkdown ? t.write : t.type} />
  </div>
}
