import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

export const here = path.dirname(fileURLToPath(import.meta.url))
export const repo = path.resolve(here, '../../..')
export const tools = path.resolve(process.env.BENCH_DEPS || 'node_modules')
const read = file => fs.readFileSync(file, 'utf8')
const write = fs.writeFileSync
const project = path.join(repo, 'node_modules')

const shell = {
  workspace: 'flex h-dvh overflow-hidden',
  sidebar: 'flex flex-col min-w-0 overflow-hidden [width:clamp(224px,17.5vw,300px)] flex-none [background:var(--panel)] [border-right:1px_solid_var(--line)] [padding:0_14px] gap-[8px]',
  document: 'flex flex-col min-w-0 overflow-hidden bg-white flex-1 [--gutter:clamp(24px,2.6vw,52px)] [container:doc_/_inline-size]',
  preview: 'min-h-0 flex-1 min-w-0 overflow-auto overscroll-contain',
  assistant: 'flex flex-col min-w-0 overflow-hidden bg-white [width:clamp(318px,29vw,480px)] flex-none [border-left:1px_solid_var(--line)]',
  messages: 'flex-1 min-h-0 overflow-auto p-[20px] overscroll-contain',
  question: 'bg-[#eaf1ff] text-[#172746] [padding:10px_14px] [border-radius:16px_16px_4px_16px] max-w-[89%] w-fit [margin:0_0_18px_auto] whitespace-pre-wrap wrap-anywhere',
  response: 'mb-[22px]',
}
// The renderer still emits the same elements. All utilities are static, on the article only.
// Keep preview container queries and the assistant's compact heading sizes as shared adapters.
const body = {
  '': 'wrap-anywhere leading-[1.68] text-[#171e2b]',
  ':is(h1,h2,h3,h4,h5,h6)': '[margin:1.1em_0_.5em] leading-[1.35] text-[#080f1c] font-bold',
  h1: 'text-[2.24em] tracking-[-.025em] mb-[.4em]',
  h2: 'text-[1.52em]',
  h3: 'text-[1.22em]',
  '>:first-child': 'mt-0',
  p: '[margin:0_0_.7em]',
  ':is(ul,ol)': '[margin:.45em_0_1em] pl-[1.8em]',
  li: 'pl-[.2em] [margin:.15em_0]',
  'li::marker': '[color:var(--accent)] [font-weight:550]',
  '.task-list-item': 'list-none',
  '.task-list-item_input': 'ml-[-1.8em]',
  blockquote: '[border-left:3px_solid_var(--accent)] [margin:1.2em_0] [padding:.15em_1.4em] text-[#34415b]',
  'blockquote_p:last-child': 'mb-0',
  hr: '[margin:2em_0] [border-bottom:0] [border-inline:0] [border-top:1px_solid_var(--line)]',
  img: 'block max-w-full h-auto rounded-[6px]',
  '.external-image': 'inline-flex items-center gap-[6px]',
  code: 'bg-[#eef2fa] [padding:.16em_.35em] rounded-[4px] text-[.92em] [font-family:SFMono-Regular,Consolas,monospace]',
  '.code': 'relative [margin:1em_0]',
  '.code_pre': 'bg-[#f3f6fb] [border:1px_solid_var(--line)] [padding:1em_44px_1em_1em] [border-radius:var(--corner)] overflow-auto leading-[1.6]',
  '.code_code': 'bg-transparent p-0',
  '.code_.icon': 'absolute right-[6px] top-[6px] bg-[#f3f6fb] [color:var(--muted)]',
  '.code_svg': 'w-[16px]',
  '.table-scroll': 'overflow-auto [margin:1em_0]',
  table: 'border-collapse min-w-full text-left',
  th: 'bg-[#f5f7fb]',
  ':is(td,th)': '[padding:7px_12px] [border:1px_solid_var(--line)]',
}

function utilities(name) {
  if (name !== 'prose') return shell[name].split(' ').map(c => 'tw:' + c).join(' ')
  return Object.entries(body).flatMap(([sel, classes]) => {
    const variant = sel ? '[&' + (sel.startsWith('>') ? '' : '_') + sel + ']:' : ''
    return classes.split(' ').map(c => 'tw:' + variant + c)
  }).join(' ')
}

function migrate(dir, group) {
  const names = [...Object.keys(shell), ...(group === 'C' ? ['prose'] : [])]
  for (const file of ['Workspace', 'Assistant', 'Sidebar', 'Markdown']) {
    const f = path.join(dir, file + '.tsx')
    let jsx = read(f)
    for (const name of names) {
      jsx = jsx.replaceAll('className="' + name + '"', () =>
        'className={' + JSON.stringify(name + ' ' + utilities(name)) + '}')
    }
    write(f, jsx)
  }
  const styles = path.join(dir, 'styles.css')
  const panels = path.join(dir, 'panels.css')
  // The baseline uses one rule per line here. Leave responsive overrides unlayered.
  let css = read(styles)
    .replace(/^\.(workspace|sidebar|document|preview) \{.*\}\n/gm, '')
    .replace(/^\.sidebar, \.document, \.assistant \{.*\}\n/m, '')
    .replace('.editor-wrap, .preview, .writing, .editor', '.editor-wrap, .writing, .editor')
  if (group === 'C') {
    css = css.replace(/^(body, h1, h2, h3, p, pre|svg|button, input, select, textarea|button|\.icon) \{[^}]*\}/gm, '@layer base { $& }')
      .replace('.code pre, .tool pre {', '.tool pre {')
      .replace(/^\.(prose|code|table-scroll) .*\}\n/gm, '')
    assert(!css.includes('.prose li'))
  }
  write(styles, `@layer theme, base, components, utilities;
@import "tailwindcss/theme.css" layer(theme) prefix(tw);
@import "tailwindcss/utilities.css" layer(utilities) prefix(tw) source(none);
@source "./";
` + css)
  write(panels, read(panels).replace(/^\.(assistant|messages|question|response) \{.*\}\n/gm, ''))
}

// Same production pipeline in every group. Capture the synchronous Markdown function only.
function timingPlugin() {
  let patched = false
  return {
    name: 'time-markdown',
    transform(code, id) {
      if (!id.endsWith('/react-markdown/lib/index.js')) return
      const original = 'return post(processor.runSync(processor.parse(file), file), options)'
      assert(code.includes(original), 'Check react-markdown version')
      patched = true
      return code.replace('export function Markdown(options) {',
        'export function Markdown(options) { const start = performance.now()')
        .replace(original, `const beforeParse = performance.now()
          const tree = processor.runSync(processor.parse(file), file)
          const afterParse = performance.now()
          const result = post(tree, options)
          window.pipeline = [afterParse - beforeParse, performance.now() - start, (window.pipeline?.[2] || 0) + 1]
          return result`)
    },
    buildEnd(error) { if (!error) assert(patched, 'Timing hook did not run') },
  }
}

export async function compile(temp) {
  const { build } = await import(pathToFileURL(path.join(project, 'vite/dist/node/index.js')))
  const { default: tailwind } = await import(pathToFileURL(path.join(tools, '@tailwindcss/vite/dist/index.mjs')))
  for (const group of ['A', 'B', 'C']) {
    const root = path.join(temp, group)
    const dir = path.join(root, 'src/web')
    fs.mkdirSync(root, { recursive: true })
    fs.cpSync(path.join(repo, 'src/web'), dir, { recursive: true })
    fs.copyFileSync(path.join(repo, 'src/locale.ts'), path.join(root, 'src/locale.ts'))
    for (const file of ['tsconfig.json', 'index.html']) fs.copyFileSync(path.join(repo, file), path.join(root, file))
    for (const file of ['undoc.svg', 'spark.svg']) {
      fs.mkdirSync(path.join(root, 'public'), { recursive: true })
      fs.copyFileSync(path.join(repo, 'public', file), path.join(root, 'public', file))
    }
    for (const dep of [...Object.keys(JSON.parse(read(path.join(repo, 'package.json'))).dependencies), 'tailwindcss']) {
      const dest = path.join(root, 'node_modules', dep)
      fs.mkdirSync(path.dirname(dest), {recursive:true})
      fs.symlinkSync(path.join(dep === 'tailwindcss' ? tools : project, dep), dest, 'dir')
    }
    write(path.join(root, 'index.html'), read(path.join(root, 'index.html')).replace('/src/web/main.tsx', '/fixture.tsx'))
    fs.copyFileSync(path.join(here, 'fixture.tsx'), path.join(root, 'fixture.tsx'))
    fs.copyFileSync(path.join(here, 'reply.tsx'), path.join(dir, 'Assistant.tsx'))
    write(path.join(dir, 'documents.ts'), `
      export class Documents {
        file = { path: 'docs/notes.md', type:'file', content:window.doc, version:1, mtimeMs:0 }
        state = { file:this.file, files:[{path:'docs',type:'dir'},this.file], online:true, sessions:0 }
        snapshot = () => this.state
        subscribe = () => () => {}
        connect = () => {}
        open = path => { window.opened = path }
      }`)
    const workspace = path.join(dir, 'Workspace.tsx')
    const original = 'preview && <div className="preview"'
    assert(read(workspace).includes(original))
    write(workspace, read(workspace).replace(original, '(preview || window.retain) && <div hidden={!preview} className="preview"'))
    if (group !== 'A') migrate(dir, group)
    write(path.join(root, 'switch.css'), `
      :root[data-mode=dark] {color-scheme:dark; --panel:#191918; --ink:#f7f4ed; --muted:#b6b1a8;
        --line:#393835; --accent:#ffab76; --tint:#442e23; color:var(--ink); background:#1e1e1d}
      [data-mode=dark] :is(.document,.assistant,.prose,.question) {background:#1e1e1d;color:#e0ded9}
      [data-mode=dark] .prose :is(h1,h2,h3,h4,h5,h6,blockquote) {color:var(--ink)}
      [data-mode=dark] .prose :is(code,pre,th,.icon) {background:#292928;color:var(--ink)}
    `)
    await build({ root, configFile:false, logLevel:'error', cacheDir:path.join(root,'.vite'),
      plugins:[timingPlugin(), ...(group === 'A' ? [] : [tailwind()])] })
  }
}
