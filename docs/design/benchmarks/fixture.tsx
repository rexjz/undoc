// Vite entry copied into a temporary project by run.mjs. No backend or sockets.
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { I18n } from './src/web/i18n'
import Workspace from './src/web/Workspace'
import './switch.css'

window.fetch = async url => {
  if (!String(url).endsWith('/sessions')) throw Error('Unexpected fetch')
  return Response.json({enabled:true, activeId:'sample', sessions:[], requireApproval:true})
}

function section(i: number) {
  return [
    '## ' + i + '. Recovery · 恢复写作',
    '',
    'Writing should stay **responsive**. 网络不稳定时先保留本地副本，恢复后再重试。' +
      ' Acknowledge each `revision`, ~~overwrite~~ compare [版本记录](history.md) and [spec](https://example.invalid/spec).',
    '',
    '> Preserve the draft and its metadata. 保留原稿与时间戳。',
    '',
    '- Local queue 本地队列',
    '  - Nested detail 子项',
    '- Remote journal 日志',
    '',
    '1. Read 读取',
    '2. Write 写入',
    '',
    '- [x] Save the draft 保存',
    '- [ ] Resolve conflict 对比',
    '',
    '| Device 设备 | Revision | Action | Result |',
    '| --- | ---: | --- | --- |',
    ...['Desktop', 'Mobile', 'Web'].map((name, j) =>
      '| ' + name + ' | ' + (i * 10 + j) + ' | Compare 合并 | ' + (j ? 'Pending 等待' : 'Saved 完成') + ' |'),
    '',
    '```ts',
    'const next = await queue.push({ revision: ' + i + ', body: "Keep an offline copy of the document. 离线副本" })',
    'if (!next.ok) await compare(next, local)',
    '```',
    '',
    '### Notes · 备注',
    '',
    '本次记录仅作演示。Visit https://example.invalid/notes/' + i + ' for more information.',
    '',
    '---',
    '',
  ].join('\n')
}

const root = createRoot(document.getElementById('root')!)
const user = { id: 'fixture', email: 'test@example.invalid', profile: { locale: 'en' } }
const space = { id: 'sample', role: 'owner', name: 'Writing' }
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
const now = () => performance.now()
const q = (s: string) => document.querySelector<HTMLElement>(s)!
const docs = [1, 10, 60].map(n => '# Sync notes · 同步记录\n\n' + Array.from({length:n}, (_,i) => section(i + 1)).join('\n'))
const tail = '\n**Next step** · 追加一个回复片段。Check the latest `revision` before retrying.'
const edit = () => q(':is(.segments,[data-view-switch]) button:first-child').click()
const preview = () => q(':is(.segments,[data-view-switch]) button:last-child').click()
let seq = 0

window.lab = {
  docs, tail,
  async init(size: number) {
    window.retain = false
    window.doc = docs[size]
    window.reply = 'Ready.'
    delete document.documentElement.dataset.mode
    flushSync(() => root.render(<I18n user={user}><Workspace key={++seq} user={user} space={space} spaces={[space]} /></I18n>))
    for (let i = 0; i < 180; i++) {
      if (q('.cm-content') && (innerWidth <= 1000 || q('.response article'))) break
      await frame()
    }
    if (!q('.cm-content')) throw Error('Editor did not mount')
    await document.fonts.ready
    await frame(); await frame(); await frame()
  },
  async prepare(action: string) {
    if (action === 'return' || action === 'retain') {
      window.retain = action === 'retain'
      flushSync(edit)
      if (!!q('.preview article') !== window.retain) throw Error('Unexpected preview lifetime')
    } else if (action === 'ai') {
      flushSync(() => window.setReply(window.doc))
    }
    await frame(); await frame()
  },
  async measure(action: string) {
    await frame()
    window.pipeline = [0, 0, 0]
    const start = now()
    if (action === 'theme') document.documentElement.dataset.mode = 'dark'
    else if (action === 'ai') flushSync(() => window.setReply(window.doc + tail))
    else flushSync(preview)
    const sync = now() - start
    await frame()
    const visible = now() - start
    const article = q(action === 'ai' ? '.response article' : '.preview article')
    if (!article || article.closest('[hidden]')) throw Error('Missing article')
    return [visible, sync, ...window.pipeline]
  },
  async scroll(count: number) {
    const el = q('.preview')
    const max = el.scrollHeight - el.clientHeight
    if (max < 100) throw Error('No scroll range')
    const intervals = []
    el.scrollTop = 0
    await frame(); await frame()
    let last = now()
    for (let i = 1; i <= count; i++) {
      el.scrollTop = Math.min(max, count * 96) * i / count
      await frame()
      const t = now()
      intervals.push(t - last)
      last = t
    }
    if (el.scrollTop < 90) throw Error('Scroll did not move')
    el.scrollTop = 0
    return intervals
  }
}
