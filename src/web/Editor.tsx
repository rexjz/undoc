import { useRef, useState, type ComponentType } from 'react'
import CodeMirror, { Decoration, EditorView, keymap, type ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { Bold, Code, Heading2, Italic, Link2, List, ListChecks, Paperclip, Quote, X } from 'lucide-react'
import { attachment, base, request, type DocumentFile } from './api'
import { Alert, IconButton, useTask } from './ui'

type Format = [ComponentType, string, string, string?, string?]
const formats: Format[] = [
  [Heading2, '二级标题', '## '],
  [Bold, '粗体 (Ctrl/⌘ B)', '**', '**'],
  [Italic, '斜体 (Ctrl/⌘ I)', '*', '*'],
  [Quote, '引用', '> '],
  [List, '项目列表', '- '],
  [ListChecks, '待办事项', '- [ ] '],
  [Code, '行内代码', '`', '`'],
  [Link2, '链接', '[', '](https://)', '链接文字'],
]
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
const extensions = [
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ 'aria-label': '文档正文', spellcheck: 'false', role: 'textbox', 'aria-multiline': 'true' }),
  keymap.of([
    { key: 'Mod-b', run: view => format(view, formats[1]) },
    { key: 'Mod-i', run: view => format(view, formats[2]) },
  ]),
]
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
const mdExtensions = [...extensions, markdown(), headings]
const setup = {
  lineNumbers: false, foldGutter: false, highlightActiveLine: false,
  highlightActiveLineGutter: false, autocompletion: false, closeBrackets: false,
}

export default function Editor({ file, id, edit, uploading }: {
  file: DocumentFile; id: string; edit: (text: string) => void; uploading: (busy: boolean) => void
}) {
  const ref = useRef<ReactCodeMirrorRef>(null)
  const picker = useRef<HTMLInputElement>(null)
  const task = useTask()
  const [hover, setHover] = useState(false)
  const isMarkdown = /\.(md|markdown|mdx)$/i.test(file.path)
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
  return <div className={'writing' + (hover ? ' drag' : '')}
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
    <div className="formatbar" role="toolbar" aria-label="编辑工具">
      {isMarkdown && formats.map(([Icon, title], i) => <IconButton key={title} title={title} onClick={() => {
        if (ref.current?.view) format(ref.current.view, formats[i])
      }}><Icon /></IconButton>)}
      <input type="file" hidden ref={picker} onChange={e => {
        if (e.target.files?.[0]) upload(e.target.files[0])
        e.target.value = ''
      }} />
      <IconButton title="上传附件" disabled={task.pending} onClick={() => picker.current?.click()}><Paperclip /></IconButton>
      {task.pending && <small>上传中…</small>}
    </div>
    {task.error && <div className="notice"><Alert>{task.error}</Alert><IconButton title="关闭" onClick={() => task.setError('')}><X /></IconButton></div>}
    <CodeMirror ref={ref} value={file.content} onChange={edit} height="100%" className="editor"
      extensions={isMarkdown ? mdExtensions : extensions} basicSetup={setup} indentWithTab={false}
      autoFocus={!file.content} placeholder={isMarkdown ? '开始写作，支持 Markdown…' : '开始输入…'} />
  </div>
}
