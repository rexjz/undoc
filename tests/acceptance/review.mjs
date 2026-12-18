// Run against a local Wrangler instance configured with the loopback fixture.
// The fixture provides only model responses. D1, DO, WebSockets, AI SDK,
// document operations, approval and reconnect all use the application stack.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'
import { fixture } from './provider.mjs'

const origin = 'http://127.0.0.1:' + Number(process.env.TEST_PORT || 8787)
const { server, calls } = fixture()
server.listen(19918, '127.0.0.1')
await once(server, 'listening')
let cookie = ''
let space
const sockets = new Set()

async function api(path, method = 'GET', data, status) {
  const res = await fetch(origin + path, {
    method, headers: { origin, cookie, 'content-type': 'application/json' },
    body: JSON.stringify(data), signal: AbortSignal.timeout(15000),
  })
  const result = await res.text()
  assert.ok(status ? res.status === status : res.ok, [method, path, res.status, result.slice(0, 200)].join(' '))
  if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
  return result ? JSON.parse(result) : null
}

async function connect(path) {
  const ws = new WebSocket(origin.replace('http:', 'ws:') + path, { origin, headers: { cookie }, handshakeTimeout: 5000 })
  sockets.add(ws)
  ws.on('error', error => console.error(error.message))
  ws.on('close', () => sockets.delete(ws))
  await once(ws, 'open')
  return ws
}

async function until(description, check) {
  const deadline = Date.now() + 15000
  do {
    const value = await check()
    if (value) return value
    await sleep(150)
  } while (Date.now() < deadline)
  throw new Error(description + ' timed out. Provider calls: ' + JSON.stringify(calls))
}

try {
  await api('/api/register', 'POST', { email: crypto.randomUUID() + '@example.org', password: crypto.randomUUID() })
  const { space: { id } } = await api('/api/spaces', 'POST', { name: 'Approval acceptance' })
  space = '/api/spaces/' + id
  const docs = space + '/docs/'
  const chat = '/agents/space-do/' + id
  assert.equal((await api(chat + '/sessions')).enabled, true, 'Configure the local fixture as AI provider')
  const changes = async () => (await api(docs + 'changes')).changes
  const history = () => api(chat + '/get-messages')
  const file = () => api(docs + 'file?path=review.md')
  const path = 'review.md'
  const original = await api(docs + 'file', 'PUT', { path, content: 'original', version: 0 })
  for (const outcome of ['reject', 'approve', 'conflict']) {
    const previous = await file()
    const prompt = process.argv.includes('--shell') ? 'run_bash' : 'write_file'
    if (outcome === 'conflict') {
      await api(docs + 'file', 'PUT', { path, content: 'new base', version: previous.version })
    }
    const base = await file()
    const ws = await connect(chat)
    const message = { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: prompt + ' ' + outcome }] }
    const count = calls.length
    ws.send(JSON.stringify({ type: 'cf_agent_use_chat_request', id: crypto.randomUUID(),
      init: { method: 'POST', body: JSON.stringify({ trigger: 'submit-message', messages: [message] }) } }))
    await until('first token', () => calls.length > count)
    ws.close()
    const review = await until('approval while disconnected', async () =>
      (await history()).at(-1)?.parts.find(p => p.state === 'approval-requested'))
    assert.equal((await file()).content, base.content)
    assert.deepEqual((await changes()).map(c => [c.path, c.before, c.after]), [[path, base.content, '草稿']])
    if (outcome === 'conflict') {
      await api(docs + 'file', 'PUT', { path, content: 'concurrent human edit', version: base.version })
    }
    const reconnected = await connect(chat)
    reconnected.send(JSON.stringify({ type: 'cf_agent_tool_approval', toolCallId: review.toolCallId,
      approvalId: review.approval.id, approved: outcome !== 'reject', autoContinue: true }))
    await until('resolve ' + outcome, async () => (await history()).slice(-2).some(m =>
      m.parts.some(p => p.toolCallId === review.toolCallId && ['output-denied','output-available','output-error'].includes(p.state))))
    await until('remove stale drafts', async () => !(await changes()).length)
    const expected = { reject: original.content, approve: '草稿', conflict: 'concurrent human edit' }
    assert.equal((await file()).content, expected[outcome])
    reconnected.close()
    console.log('PASS', prompt, 'disconnect, reconnect and', outcome)
  }
} finally {
  for (const socket of sockets) socket.terminate()
  server.close()
  server.closeAllConnections()
  if (space) await api(space, 'DELETE')
}
