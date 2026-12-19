// Node only. Read the saved observations without building or launching a browser.
import assert from 'node:assert/strict'
import fs from 'node:fs'
const input = JSON.parse(fs.readFileSync(process.argv[2] || new URL('observations.json',import.meta.url)))
const {env, records, fields} = input
assert.equal(records.length,env.rounds)
const sorted = a => [...a].sort((x,y)=>x-y)
function median(a) {
  const v=sorted(a)
  return (v[Math.floor((v.length-1)/2)] + v[Math.floor(v.length/2)])/2
}
const pct = (a,p) => sorted(a)[Math.ceil(p*a.length)-1]
const fmt = x => x.toFixed(2)
const pair = (b,a) => b.map((n,i)=>n-a[i])
const stats = xs => [median(xs),pct(xs,.9)].map(fmt).join('/')
const mad = xs => median(xs.map(x=>Math.abs(x-median(xs))))
let seed=736124
function random() {
  seed=(Math.imul(1664525,seed)+1013904223)>>>0
  return seed/4294967296
}
// Resample complete, matched rounds. Descriptive only: consecutive rounds can share load.
function interval(delta) {
  const samples=Array.from({length:3000},()=>median(delta.map(()=>delta[Math.floor(random()*delta.length)])))
  return fmt(median(delta))+' ['+[pct(samples,.025),pct(samples,.975)].map(fmt).join(', ')+']'
}
const groups = ['A','B','C'].filter(key=>key in records[0])
console.log('ms · median/p90 per case', groups.join('/'), '· MAD(A) · differences vs A · paired median [bootstrap 95%]')
for (const size of env.sizes) {
  console.log('\n', size)
  const series=(g,a,f)=>records.map(r=>{
    const row=r[g][size][a]
    if(f==='style+layout') return row[fields.indexOf('style')]+row[fields.indexOf('layout')]
    return row[fields.indexOf(f)]
  })
  for(const a of env.actions) {
    for(const f of ['nextFrame','sync','parseRun','pipeline','style','layout','style+layout','task']) {
      const samples=groups.map(g=>series(g,a,f))
      const [x,...others]=samples
      const deltas=others.map(b=>fmt(median(b)-median(x))).join('/')
      const ci=['nextFrame','style+layout'].includes(f) ? others.map(b=>interval(pair(b,x))).join(' · ') : ''
      console.log(a,f,...samples.map(stats),fmt(mad(x)),deltas,ci)
    }
  }
  console.log('retain minus return (A), paired:',interval(pair(series('A','retain','nextFrame'),series('A','return','nextFrame'))))
}
for(const g of groups){
  const steps=records.flatMap(r=>r[g].long.scroll)
  console.log('scroll',g,steps.length,'p50/p95/max',...[median(steps),pct(steps,.95),Math.max(...steps)].map(fmt),
    '>25ms',steps.filter(t=>t>25).length)
}
console.log('1-minute load min/max',Math.min(...records.map(r=>r.load)),Math.max(...records.map(r=>r.load)))
console.log(input.docs, 'tail bytes',input.tailBytes)
