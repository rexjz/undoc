// Run against a local Wrangler instance configured with the loopback fixture.
// The fixture provides only model responses. D1, DO, WebSockets, AI SDK,
// document operations, approval and reconnect all use the application stack.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'
import { fixture } from './provider.mjs'

const origin = 'http://127.0.0.1:' + Number(process.env.TEST_PORT || 8787)
const automatic = process.argv.includes('--auto')
const plan = {}
const { server, calls } = fixture(automatic ? plan : undefined)
server.listen(Number(process.env.TEST_PROVIDER_PORT || 19918), '127.0.0.1')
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
  const sessions = await api(chat + '/sessions')
  assert.equal(sessions.enabled, true, 'Configure the local fixture as AI provider')
  assert.equal(sessions.requireApproval, !automatic, 'Use --auto with default settings or set AI_REQUIRE_APPROVAL=true')
  const changes = async () => (await api(docs + 'changes')).changes
  const history = () => api(chat + '/get-messages')
  const file = () => api(docs + 'file?path=review.md')
  const path = 'review.md'
  const original = await api(docs + 'file', 'PUT', { path, content: 'original', version: 0 })
  if (automatic) {
    const commits = async () => (await api(docs + 'history')).commits
    const write = ['write_file', { path, content: 'automatic' }]
    const shell = script => ['run_bash', {script: 'cd /workspace && ' + script}]
    const summary = runId => ['commit_staging', {runId, summary: 'Automatic update'}]
    async function turn(name, steps, status, {count = 1, finishReason, disconnect, beforeFinish} = {}) {
      const ws = await connect(chat)
      const id = crypto.randomUUID()
      const message = { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: name }] }
      const start = calls.length
      const gate = Promise.withResolvers()
      Object.assign(plan, { steps, finishReason, beforeFinish: beforeFinish ? () => gate.promise : undefined })
      ws.send(JSON.stringify({ type: 'cf_agent_use_chat_request', id,
        init: { method: 'POST', body: JSON.stringify({ trigger: 'submit-message', messages: [message] }) } }))
      await until('start ' + name, () => calls.length > start)
      if (disconnect) ws.close()
      if (beforeFinish) {
        try {
          await until('wait for last model step', () => calls.at(-1).name === 'summary')
          assert.equal((await changes()).length, count)
          await beforeFinish(() => ws.send(JSON.stringify({type:'cf_agent_chat_request_cancel', id})))
        } finally {
          gate.resolve()
        }
      }
      if (status) {
        const result = await until(name, async () => {
          const messages = await history()
          const latest = messages.at(-1)
          if (messages.at(-2)?.id !== message.id) return
          assert.equal(latest.parts.some(p => p.state === 'approval-requested'), false)
          return latest.parts.find(p => p.type === 'data-undoc-apply')?.data
        })
        assert.deepEqual(result, {status, count})
      }
      await until('cleanup', async () => !(await changes()).length)
      ws.close()
      console.log('PASS', name)
    }
    await turn('write and explicitly finalize while disconnected', run => [write, summary(run)], 'applied', {disconnect:true})
    assert.equal((await file()).content, 'automatic')
    const first = (await commits())[0]
    assert.equal(first.author, 'agent')
    assert.equal(first.summary, 'Automatic update')
    // A length stop skips even the complete sibling. Neither call can
    // wait on the client or prevent the next edit in the same session.
    const before = await file()
    await turn('truncated parallel write', () => [
      ['write_file', {path, content:'discard'}],
      ['edit_file', {path, find:'discard', replace:'partial'}, true],
    ], 'failed')
    const failed = (await history()).at(-1).parts.filter(p => p.type.startsWith('tool-'))
    assert.deepEqual(failed.map(p => p.state), ['output-available', 'output-error', 'output-error'])
    assert.match(failed[1].errorText, /输出达到长度限制|output limit/)
    assert.match(failed[2].errorText, /参数不完整|invalid arguments/)
    assert.deepEqual(await file(), before)
    assert.deepEqual((await commits())[0], first)
    await turn('implicit edit', () => [['edit_file', {path, find:'automatic', replace:'edited'}]], 'applied')
    assert.equal((await file()).content, 'edited')
    assert.equal((await file()).version, before.version + 1)
    await turn('implicit deletion', () => [['delete_file', {path}]], 'applied')
    assert.deepEqual((await api(docs + 'tree')).files, [])
    await api(docs + 'restore', 'POST', {id:first.id, head:(await commits())[0].id})
    assert.equal((await file()).content, 'automatic')
    await turn('sandbox creates and deletes without commit', () => [shell('rm review.md && printf test > sandbox.md')], 'applied', {count:2})
    assert.deepEqual((await api(docs + 'tree')).files.map(f => f.path), ['sandbox.md'])
    assert.equal((await api(docs + 'file?path=sandbox.md')).content, 'test')
    await turn('sandbox writes with summary', run => [shell('printf original > review.md'), summary(run)], 'applied')
    assert.equal((await file()).content, 'original')
    await turn('atomic conflict', run => [write, ['delete_file', {path:'sandbox.md'}], summary(run)], 'conflict', {
      count: 2,
      beforeFinish: async () => {
        const base = await file()
        assert.equal(base.content, 'original')
        await api(docs + 'file', 'PUT', {path, content:'manual', version:base.version})
      },
    })
    assert.equal((await api(docs + 'file?path=sandbox.md')).content, 'test')
    const head = (await commits())[0]
    await turn('truncated after commit_staging', run => [write, summary(run)], 'failed', {finishReason:'length'})
    await turn('failed command discards earlier writes', () => [write, shell('exit 1')], 'failed')
    await turn('cancel during final answer', run => [write, summary(run)], null, {
      beforeFinish: async cancel => {
        cancel()
        await until('cancel', async () => !(await changes()).length)
      },
    })
    const owner = cookie
    const email = crypto.randomUUID() + '@example.org'
    try {
      cookie = ''
      await api('/api/register', 'POST', {email, password:crypto.randomUUID()})
      const editor = cookie
      cookie = owner
      await api(space + '/members', 'POST', {email, role:'editor'})
      cookie = editor
      await turn('editor demotion before publish', run => [write, summary(run)], 'denied', {
        beforeFinish: async () => {
          cookie = owner
          await api(space + '/members', 'POST', {email, role:'viewer'})
        },
      })
    } finally {
      cookie = owner
    }
    assert.equal((await file()).content, 'manual')
    assert.deepEqual((await commits())[0], head)
  } else for (const outcome of ['reject', 'approve', 'conflict']) {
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
