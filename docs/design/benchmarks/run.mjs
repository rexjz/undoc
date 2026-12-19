import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { compile, repo, tools } from './build.mjs'

const { chromium } = await import(pathToFileURL(path.join(tools, 'playwright-core/index.mjs')))
const out = process.argv[2] ?? '/tmp/undoc-markdown.json'
const rounds = Number(process.argv[3] ?? 24)
const warm = Number(process.env.WARM ?? 3)
const offset = Number(process.env.OFFSET ?? 0)
const tmp = fs.mkdtempSync('/tmp/undoc-md-run-')
const variants = ['ABC', 'BCA', 'CAB', 'CBA', 'ACB', 'BAC']
const sizes = ['short', 'normal', 'long']
const actions = ['mount', 'return', 'retain', 'theme', 'ai']
const frames = 24
const hash = b => createHash('sha256').update(b).digest('hex').slice(0,16)
const version = (root, name) => JSON.parse(fs.readFileSync(path.join(root,name,'package.json'))).version
const result = {
  env: {
    date:new Date().toISOString(), revision:execFileSync('git',['rev-parse','--short','HEAD'],{cwd:repo, encoding:'utf8'}).trim(),
    cpu:os.cpus()[0].model, cores:os.availableParallelism(), os:os.platform()+' '+os.release(), node:process.version,
    versions:Object.fromEntries(['react','react-markdown','remark-gfm','vite','@uiw/react-codemirror'].map(name =>
      [name,version(path.join(repo,'node_modules'),name)]).concat(['tailwindcss','@tailwindcss/vite','playwright-core'].map(name=>[name,version(tools,name)]))),
    rounds, warm, offset, frames, variants, sizes, actions, viewport:[1440,900],
  },
  units:'ms', fields:['nextFrame','sync','parseRun','pipeline','calls','style','layout','task'],
  checks:{}, records:[],
}

console.log('Temporary root:', tmp)
await compile(tmp)
const browser = await chromium.launch()
try {
  result.env.chromium = browser.version()
  const ctx = await browser.newContext({viewport:{width:1440,height:900}, locale:'en-US', timezoneId:'UTC',
    deviceScaleFactor:1, reducedMotion:'reduce', serviceWorkers:'block', offline:true})
  const page = await ctx.newPage()
  const errors = []
  let group
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => {if (msg.type() === 'error') errors.push(msg.text())})
  const origin = 'https://fixture.invalid'
  await ctx.route('**/*', route => {
    const {origin:host,pathname} = new URL(route.request().url())
    if (host !== origin || !/^\/(index\.html|assets\/[\w.-]+|(?:undoc|spark)\.svg)$/.test(pathname)) {
      errors.push(route.request().url())
      return route.abort()
    }
    return route.fulfill({path:path.join(tmp,group,'dist',pathname.slice(1))})
  })
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('Performance.enable',{timeDomain:'timeTicks'})
  async function metrics() {
    const {metrics} = await cdp.send('Performance.getMetrics')
    const data = Object.fromEntries(metrics.map(m=>[m.name,m.value]))
    return ['RecalcStyleDuration','LayoutDuration','TaskDuration'].map(k=>data[k]*1000)
  }
  async function navigate(g) {
    group=g
    await page.goto(origin+'/index.html')
    assert.deepEqual(errors,[])
    await page.waitForFunction(()=>!!window.lab,null,{timeout:5000})
  }
  async function init(i) {
    await page.evaluate(size=>window.lab.init(size),i)
    assert.deepEqual(errors,[])
  }
  async function measure(action) {
    if (action !== 'mount') await page.evaluate(a=>window.lab.prepare(a),action)
    const before = await metrics()
    const data = await page.evaluate(a=>window.lab.measure(a),action)
    const after = await metrics()
    assert.equal(data[4],['retain','theme'].includes(action) ? 0 : 1, action)
    return [...data,...after.map((v,i)=>v-before[i])].map(n=>{
      assert(Number.isFinite(n))
      return +n.toFixed(3)
    })
  }
  // Compare a complete short article and the assistant part, not just a visible title.
  async function snapshot() {
    return page.evaluate(()=>{
      const q = s=>document.querySelector(s)
      const preview=q('.preview')
      const a=preview.querySelector('article')
      const all=Array.from(document.querySelectorAll(
        '.workspace,.sidebar,.document,.preview,.assistant,.messages,.question,.response,article,article *'))
      const styles=all.map(e=>{
        const s=getComputedStyle(e), r=e.getBoundingClientRect()
        const marker=getComputedStyle(e,'::marker')
        return [e.tagName,r.x,r.y,r.width,r.height,s.font,s.fontSize,s.fontFamily,s.lineHeight,s.color,s.backgroundColor,
          s.margin,s.padding,s.borderTop,s.borderLeft,s.overflowX,s.overflowY,s.whiteSpace,s.listStyleType,
          marker.color,marker.fontWeight,s.letterSpacing,s.textAlign,s.borderRadius,s.overflowWrap]
      })
      return {styles, html:a.innerHTML, height:a.scrollHeight, width:a.clientWidth, overflow:
        [document.documentElement,preview,a,q('.messages')].filter(Boolean).some(e=>e.scrollWidth>e.clientWidth+1),
        list:getComputedStyle(a.querySelector('ul > li')).listStyleType,
        order:getComputedStyle(a.querySelector('ol > li')).listStyleType,
        tasks:Array.from(a.querySelectorAll('input')).map(e=>[e.disabled,e.checked]),
        cells:a.querySelectorAll('table td').length,
        external:a.querySelector('a[href^="https"]').rel,
        structure:['h1','h2','h3','blockquote','del','pre code','.table-scroll','button.icon'].every(s=>a.querySelector(s)),
        code:[a.querySelector('pre').clientWidth,a.querySelector('pre').scrollWidth]}
    })
  }

  for (const width of [1440,390,320]) {
    await page.setViewportSize({width,height:width===1440?900:800})
    const refs = {}
    for (const g of 'ABC') {
      await navigate(g)
      await init(0)
      await measure('mount')
      if (width === 1440) {
        await page.evaluate(()=>window.lab.prepare('ai'))
        await page.evaluate(()=>document.querySelector('.messages').scrollTop=0)
      }
      await page.mouse.move(0,0)
      for(const mode of ['light','dark']){
        if (mode==='dark') await measure('theme')
        const shot=hash(await page.screenshot())
        const view=await snapshot()
        assert(!view.overflow && view.structure && view.cells===12)
        assert.equal(view.list,'disc')
        assert.equal(view.order,'decimal')
        assert.deepEqual(view.tasks,[[true,true],[true,false]])
        assert.match(view.external,/noopener/)
        if(width<1000) assert(view.code[1]>view.code[0])
        if (g==='A') {
          refs[mode]={view,shot}
          result.checks[width+'-'+mode]={width:view.width,height:view.height,code:view.code,
            elements:view.styles.length,styles:hash(JSON.stringify(view.styles)),html:hash(view.html),shot}
        } else {
          const ref=refs[mode]
          for(let i=0;i<view.styles.length;i++) assert.deepEqual(view.styles[i],ref.view.styles[i],g+' '+width+' '+mode+' element '+i)
          assert.deepEqual(view,ref.view)
          assert.equal(shot,ref.shot,g+' '+width+' '+mode+' screenshot')
        }
      }
      const links=await page.evaluate(async()=>{
        const q=s=>document.querySelector(s)
        let copied
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{copied=text}}})
        q('.preview .code .icon').click()
        q('.preview a[href="history.md"]').click()
        await Promise.resolve()
        return [window.opened,copied===q('.preview pre').textContent]
      })
      assert.deepEqual(links,['docs/history.md',true])
    }
  }
  console.log('Parity passed')
  await page.setViewportSize({width:1440,height:900})
  result.docs=await page.evaluate(()=>window.lab.docs.map(s=>({bytes:new TextEncoder().encode(s).length,chars:s.length})))
  result.tailBytes=await page.evaluate(()=>new TextEncoder().encode(window.lab.tail).length)
  const stamp=Date.now()
  for (let r=-warm;r<rounds;r++){
    const index = r < 0 ? r : offset + r
    const order=variants[(index%6+6)%6]
    const round={order,load:+os.loadavg()[0].toFixed(2)}
    for (const g of order) {
      await navigate(g)
      const samples={}
      for (let n=0;n<3;n++){
        const i=((index+n)%3+3)%3
        await init(i)
        const sample={}
        for(const action of actions) {
          sample[action]=await measure(action)
          if (action==='mount') {
            const dimensions=await page.evaluate(()=>{
              const a=document.querySelector('.preview article')
              return {elements:a.querySelectorAll('*').length+1,height:a.scrollHeight,width:a.clientWidth,
                overflow:a.parentElement.scrollWidth>a.parentElement.clientWidth+1}
            })
            assert(!dimensions.overflow)
            const d=result.docs[i]
            d.geometry??=dimensions
            assert.deepEqual(dimensions,d.geometry)
          }
          if (action==='return' && i===2)
            sample.scroll=(await page.evaluate(n=>window.lab.scroll(n),frames)).map(x=>+x.toFixed(2))
        }
        samples[sizes[i]]=sample
      }
      round[g]=samples
      assert.deepEqual(errors,[])
    }
    if(r>=0) {
      result.records.push(round)
      fs.writeFileSync(out,JSON.stringify(result)+'\n')
    }
    console.log('Round',r,order,'elapsed s',Math.round((Date.now()-stamp)/1000),round.A.long.mount)
  }
} finally {
  await browser.close()
  if (!process.env.KEEP) fs.rmSync(tmp,{recursive:true,force:true})
}
