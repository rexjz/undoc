// Optional, for sessions with a per-process time limit. Output goes to stdout.
import assert from 'node:assert/strict'
import fs from 'node:fs'
const runs = process.argv.slice(2).map(f => JSON.parse(fs.readFileSync(f)))
const base = runs[0]
const records = []
const batches = []
for (const run of runs) {
  const {date,rounds,offset=0,...env} = run.env
  assert.equal(offset, records.length)
  assert.deepEqual(run.checks,base.checks)
  assert.deepEqual(run.docs,base.docs)
  assert.equal(run.tailBytes,base.tailBytes)
  for (const k of Object.keys(env)) assert.deepEqual(env[k],base.env[k])
  for (const row of run.records) {
    assert.equal(row.order,env.variants[records.length%env.variants.length])
    records.push(row)
  }
  batches.push({date,offset,completed:run.records.length})
}
const joined = {...base,env:{...base.env, rounds:records.length, batches}}
delete joined.records
console.log(JSON.stringify(joined).slice(0,-1) + ',"records":[')
console.log(records.map(r=>JSON.stringify(r)).join(',\n'))
console.log(']}')
