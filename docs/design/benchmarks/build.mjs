import { execFileSync } from 'node:child_process'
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

export const baseline = 'df4cf7eb68bd39a931d6c5886b4b7f3b31a5e20c'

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
  const { default: tailwind } = await import(pathToFileURL(path.join(project, '@tailwindcss/vite/dist/index.mjs')))
  for (const group of ['A', 'B']) {
    const root = path.join(temp, group)
    const dir = path.join(root, 'src/web')
    fs.mkdirSync(root, { recursive: true })
    if (group === 'A') {
      const input = execFileSync('git', ['archive', baseline, 'src/web', 'src/locale.ts', 'public', 'index.html', 'tsconfig.json'], {cwd:repo})
      execFileSync('tar', ['xf', '-'], {cwd:root, input})
    } else {
      for (const file of ['src/web', 'src/locale.ts', 'public', 'index.html', 'tsconfig.json']) {
        fs.cpSync(path.join(repo, file), path.join(root, file), {recursive:true})
      }
    }
    fs.symlinkSync(project, path.join(root,'node_modules'), 'dir')
    write(path.join(root, 'index.html'), read(path.join(root, 'index.html')).replace('/src/web/main.tsx', '/fixture.tsx'))
    const css = read(path.join(dir, 'main.tsx')).split('\n').filter(line => line.endsWith(".css'"))
      .map(line => line.replace("'./", "'./src/web/")).join('\n')
    assert(css)
    write(path.join(root, 'fixture.tsx'), css + '\n' + read(path.join(here, 'fixture.tsx')))
    fs.copyFileSync(path.join(here, 'reply.tsx'), path.join(root,'reply.tsx'))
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
    const original = 'preview && <div className="preview'
    assert(read(workspace).includes(original))
    write(workspace, read(workspace).replace(original, '(preview || window.retain) && <div hidden={!preview} className="preview'))
    if (group === 'A') write(path.join(root, 'switch.css'), `
      :root[data-mode=dark] {color-scheme:dark; --panel:#191918; --ink:#f7f4ed; --muted:#b6b1a8;
        --line:#393835; --accent:#ffab76; --tint:#442e23; color:var(--ink); background:#1e1e1d}
      [data-mode=dark] :is(.document,.assistant,.prose,.question) {background:#1e1e1d;color:#e0ded9}
      [data-mode=dark] .prose :is(h1,h2,h3,h4,h5,h6,blockquote) {color:var(--ink)}
      [data-mode=dark] .prose :is(code,pre,th,.icon) {background:#292928;color:var(--ink)}
    `)
    else write(path.join(root, 'switch.css'), '')
    await build({ root, configFile:false, logLevel:'error', cacheDir:path.join(root,'.vite'),
      resolve:{alias:{'agents/react':path.join(root,'reply.tsx'), '@cloudflare/ai-chat/react':path.join(root,'reply.tsx')}},
      plugins:[timingPlugin(), ...(group === 'A' ? [] : [tailwind()])] })
  }
}
