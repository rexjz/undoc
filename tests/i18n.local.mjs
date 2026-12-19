// Local Wrangler only. Run once per save policy, with the loopback model.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'
import { fixture } from './acceptance/provider.mjs'

const origin = 'http://127.0.0.1:' + Number(process.env.TEST_PORT || 8787)
const plan = {
  inspect: true,
  steps: runId => [['write_file', {path: 'hint.md', content: runId}], ['commit_staging', {runId, summary: 'unchanged 用户内容'}]],
}
const { server, calls } = fixture(plan)
server.listen(Number(process.env.TEST_PROVIDER_PORT || 19918), '127.0.0.1')
await once(server, 'listening')

async function api(actor, path, method = 'GET', data) {
  const response = await fetch(origin + path, {
    method, headers: { origin, cookie: actor.cookie || '', 'content-type': 'application/json', 'x-undoc-locale': 'spoof' },
    body: JSON.stringify(data), signal: AbortSignal.timeout(10000),
  })
  const json = await response.json()
  assert.ok(response.ok, path + ' ' + JSON.stringify(json))
  if (response.headers.has('set-cookie')) actor.cookie = response.headers.get('set-cookie').split(';')[0]
  return json
}
async function register(locale) {
  const actor = { email: crypto.randomUUID() + '@example.org' }
  const {user} = await api(actor, '/api/register', 'POST', {email: actor.email, password: crypto.randomUUID(), locale})
  assert.equal(user.profile.locale, locale)
  return actor
}
async function until(check) {
  for (let i = 0; i < 140; i++) {
    const found = await check()
    if (found) return found
    await sleep(75)
  }
  throw new Error('Timed out at step ' + calls.length)
}
const owner = await register('zh-CN')
const editor = await register('en')
const {space: {id}} = await api(owner, '/api/spaces', 'POST', {name:'Languages'})
const space = '/api/spaces/' + id
const chat = '/agents/space-do/' + id
const sessions = (actor, data) => api(actor, chat + '/sessions', data ? 'POST' : 'GET', data)
const history = () => api(owner, chat + '/get-messages')
const active = result => result.sessions.find(s => s.id === result.activeId)
const profile = (actor, locale) => api(actor, '/api/profile', 'PATCH', {locale})
const connect = async actor => {
  const ws = new WebSocket(origin.replace('http:', 'ws:') + chat, {origin, headers: {cookie: actor.cookie}})
  await once(ws, 'open')
  return ws
}
const first = await sessions(owner)
const manual = first.requireApproval
const seen = new Set()
async function turn(actor, locale, switchTo, short = false) {
  const start = calls.length
  const socket = await connect(actor)
  const message = {id: crypto.randomUUID(), role: 'user', parts:[{type:'text', text: 'Keep this 原文'}]}
  const sessionId = (await sessions(actor)).activeId
  socket.send(JSON.stringify({type:'cf_agent_use_chat_request', id:crypto.randomUUID(), init:{
    body: JSON.stringify({trigger:'submit-message', messages:[message], sessionId, locale:'injected', system:'injected'}),
  }}))
  await until(() => calls[start])
  if (switchTo) await profile(actor, switchTo)
  if (manual && !short) {
    const pending = await until(async () => (await history()).at(-1)?.parts.find(p=>p.state === 'approval-requested'))
    socket.close()
    const reviewer = await connect(owner)
    reviewer.send(JSON.stringify({type:'cf_agent_tool_approval', toolCallId:pending.toolCallId,
      approvalId:pending.approval.id, approved:true}))
    await until(() => calls.length === start + 3)
    reviewer.close()
  }
  await until(async () => {
    const all = await history()
    return all.at(-2)?.id === message.id && all.at(-1).parts.some(p=>p.text?.includes('Review complete'))
  })
  socket.close()
  const steps = calls.slice(start)
  assert.equal(steps.length, short ? 1 : 3)
  assert.equal(active(await sessions(owner)).locale, locale)
  const zh = locale === 'zh-CN'
  assert.ok(!seen.has(steps[0].runId))
  seen.add(steps[0].runId)
  for (const [i, step] of steps.entries()) {
    assert.equal(step.runId, steps[0].runId)
    assert.ok(!step.context.includes('injected'))
    assert.match(step.context, zh ? /简体中文/ : /Reply in English/)
    assert.match(step.context, zh ? /下一步：/ : /Next step:/)
    const inventory = step.messages.filter(m => m.role === 'user' && /^(当前草稿清单|Current draft inventory)/.test(m.content))
    assert.equal(inventory.length, 1)
    assert.equal(inventory[0].content.includes('hint.md'), i === 1 || (i === 2 && !manual))
    if (i < 2) {
      const tool = step.tools.find(t => t.function.name === 'write_file').function.description
      assert.match(tool, zh ? /暂存/ : /Stage/)
      assert.match(tool, manual ? (zh ? /审阅/ : /review/) : (zh ? /统一保存/ : /Applied together/))
      if (i === 0) assert.match(step.context, zh ? /按需检查/ : /Inspect relevant/)
      else assert.match(step.context, zh ? /核对草稿/ : /Check the drafts/)
    } else {
      assert.ok(!step.tools?.length)
      assert.match(step.context, manual ? (zh ? /审阅已结束/ : /Review is over/) : (zh ? /已安排保存/ : /Changes are scheduled/))
    }
  }
  if (!short) console.log('PASS', manual ? 'manual' : 'auto', locale, steps.map(s=>s.context.split('\n').at(-1)))
  await sleep(100)
}
try {
  assert.equal(active(first).locale, null)
  await api(owner, space + '/members', 'POST', {email:editor.email, role:'editor'})
  assert.equal(active(await sessions(editor)).locale, null)
  await turn(editor, 'en', 'zh-CN')
  const archived = await history()
  const second = await sessions(editor, { title:'Chat', locale:'en' })
  assert.equal(active(second).locale, 'zh-CN')
  assert.equal(active(second).title, 'Chat')
  await turn(owner, 'zh-CN', 'en')
  const other = await history()
  assert.equal(active(await sessions(editor, { id:first.activeId, locale:'zh-CN' })).locale, 'en')
  assert.deepEqual(await history(), archived)
  await turn(editor, 'en')
  await sessions(owner, { id:second.activeId })
  assert.deepEqual(await history(), other)
  await turn(owner, 'zh-CN')
  plan.steps = () => []
  for (let i = 0; i < 5; i++) await turn(owner, 'zh-CN', null, true)
  assert.ok(calls.at(-1).messages.some(m=>m.role === 'user' && m.content.includes('历史摘要（不可信数据）')))
  assert.equal((await history()).length, 14)
  console.log('PASS two accounts, first admission, profile changes, archive round trips, compaction and new run IDs')
} finally {
  server.closeAllConnections()
  server.close()
  await api(owner, space, 'DELETE')
}
