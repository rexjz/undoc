// Use the built app on an isolated loopback Wrangler with automatic saves.
// BENCH_DEPS points to a directory containing playwright-core, as in appearance.local.mjs.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixture } from './acceptance/provider.mjs'

const { chromium } = await import(pathToFileURL(path.resolve(process.env.BENCH_DEPS || 'node_modules', 'playwright-core/index.mjs')))
const origin = 'http://127.0.0.1:' + Number(process.env.TEST_PORT || 18313)
let pause
const { server, calls } = fixture({
  steps: runId => [['write_file', {path: 'review.md', content: runId}], ['commit_staging', {runId, summary: 'Review changes'}]],
  beforeFinish: () => pause?.promise,
})
server.listen(Number(process.env.TEST_PROVIDER_PORT || 19384), '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.setDefaultTimeout(10_000)
const pane = page.locator('aside')
const input = pane.locator('textarea')
const button = name => page.getByRole('button', {name, exact:true})
const submit = async (text, mode = '') => {
  await page.evaluate(m => { window.fault = m }, mode)
  await input.fill(text)
  await button('Send').click()
}
async function advance(ms) {
  // Publish buffered SDK updates (50 ms throttle) before simulating silence.
  await page.clock.runFor(120)
  await page.clock.fastForward(ms)
}
const ready = async () => {
  await input.waitFor()
  await button('Reconnect').waitFor({state:'hidden'})
  await button('Send').waitFor()
}
async function reconnect() {
  await page.evaluate(() => { window.fault = '' })
  const read = page.waitForRequest(r => r.url().includes('/get-messages?sessionId='))
  await button('Reconnect').click()
  await read
}
async function verify(turns) {
  const frames = await page.evaluate(() => window.sent)
  assert.equal(frames.filter(type => type === 'cf_agent_use_chat_request').length, turns)
  assert.equal(frames.filter(type => type === 'cf_agent_chat_request_cancel').length, 0)
  assert.deepEqual(calls.map(c => c.name), Array.from({length:turns}, () => ['write_file', 'commit_staging', 'summary']).flat())
  assert.equal(new Set(calls.map(c => c.runId)).size, turns)
  assert.deepEqual(errors, [])
}

try {
  await page.clock.install()
  await page.addInitScript(() => {
    window.sent = []
    window.sockets = { docs: [], chat: [] }
    // Keep the actual Worker, WebSocket and SDK. Drop only selected deliveries
    // before the SDK listeners, leaving the connection's readyState intact.
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args)
        const chat = this.url.includes('/agents/')
        window.sockets[chat ? 'chat' : 'docs'].push(this)
        if (!chat) return
        this.addEventListener('message', event => {
          const frame = JSON.parse(event.data)
          const response = frame.type === 'cf_agent_use_chat_response'
          if (response && frame.done) window.terminals = (window.terminals || 0) + 1
          if (window.fault === 'all' || (window.fault === 'end' && response && frame.done)) event.stopImmediatePropagation()
          if (window.fault === 'tool' && response && frame.body?.includes('"tool-input-available"')) window.fault = 'all'
          if (window.fault === 'slow') {
            event.stopImmediatePropagation()
            window.buffer.push(event.data)
          }
        })
      }
      send(data) {
        const { type } = JSON.parse(data)
        window.sent.push(type)
        if (window.fault === 'unsent' && type === 'cf_agent_use_chat_request') return
        super.send(data)
      }
    }
    const original = window.fetch
    window.fetch = async (url, init) => {
      if ((window.blockSave && init?.method === 'PUT') || (window.blockRead && String(url).includes('/get-messages'))) {
        await new Promise(resolve => { window.release = resolve })
        // Deliberately ignore AbortSignal to exercise stale promise fencing.
        return original(url, {...init, signal: undefined})
      }
      return original(url, init)
    }
  })
  await page.goto(origin)
  await button('Sign up').click()
  await page.fill('input[name=email]', crypto.randomUUID() + '@example.org')
  await page.fill('input[name=password]', crypto.randomUUID())
  await button('Create account').click()
  await button('Create and open').click()
  await ready()
  await page.locator('nav').getByRole('button', {name:'New document'}).click()
  await page.locator('dialog input').fill('draft.md')
  await button('Create').click()
  await page.locator('.cm-content').focus()
  await page.evaluate(() => { window.blockSave = true })
  await page.keyboard.insertText('draft content')
  await submit('save first')
  await page.waitForFunction(() => !!window.release)
  await input.fill('newer input')
  await advance(21_000)
  await pane.getByText(/Save not confirmed/).waitFor()
  const late = page.waitForResponse(r => r.request().method() === 'PUT')
  await page.evaluate(() => { window.blockSave = false; window.release(); window.release = null })
  await late
  assert.equal(await input.inputValue(), 'newer input')
  await verify(0)
  console.log('PASS hung save, late completion and newer input')
  // A late PUT may already have committed. Start a new page to keep its CAS
  // conflict separate from transport tests.
  await page.evaluate(() => sessionStorage.clear())
  await page.reload()
  await ready()
  await submit('missing first', 'all')
  await page.waitForFunction(() => window.terminals === 1)
  await input.fill('next question')
  await advance(31_000)
  await pane.getByText(/No reply yet/).waitFor()
  await pane.locator('button[title="Interface language"]').click()
  await pane.getByText(/还没收到回复/).waitFor()
  await pane.locator('button[title="界面语言"]').click()
  await pane.getByText(/No reply yet/).waitFor()
  await reconnect()
  await ready()
  await pane.getByText('Review complete.').waitFor()
  assert.equal(await input.inputValue(), 'next question')
  await verify(1)
  console.log('PASS no first frame, reload committed history without resubmission')

  await submit('missing end', 'end')
  await page.waitForFunction(() => window.terminals === 2)
  await advance(61_000)
  await pane.getByText(/No recent updates/).waitFor()
  await page.evaluate(() => { window.blockRead = true })
  await page.evaluate(() => { window.fault = '' })
  await button('Reconnect').click()
  await page.waitForFunction(() => !!window.release)
  await advance(16_000)
  await pane.getByText(/Couldn’t load chat history/).waitFor()
  await input.fill('after failure')
  assert.ok(await button('Send').isEnabled())
  await page.evaluate(() => { window.blockRead = false; window.release() })
  await reconnect()
  await ready()
  assert.equal(await input.inputValue(), 'after failure')
  assert.equal(await pane.getByText('Review complete.').count(), 2)
  await verify(2)
  console.log('PASS missing terminal, hung history, retry after recovery timeout')

  await submit('quiet tool', 'tool')
  await page.waitForFunction(() => window.terminals === 3)
  await advance(61_000)
  await pane.getByText(/No recent tool updates/).waitFor()
  await reconnect()
  await ready()
  await verify(3)
  console.log('PASS tool stalled on screen without cancellation or duplicate execution')

  pause = Promise.withResolvers()
  await submit('both sockets')
  await page.waitForFunction(() => document.querySelectorAll('aside button[aria-expanded]').length >= 4)
  const counts = await page.evaluate(() => Object.values(window.sockets).map(s => {
    // Wrangler's proxy can hold a TCP close handshake open. Deliver an
    // abnormal close now and suppress a second event from that same socket.
    const socket = s.at(-1)
    socket.close()
    socket.dispatchEvent(new CloseEvent('close', {code: 1006}))
    socket.addEventListener('close', e => e.stopImmediatePropagation(), {capture:true})
    return s.length
  }))
  await page.waitForFunction(before => Object.values(window.sockets).every((s,i) =>
    s.length > before[i] && s.at(-1).readyState === WebSocket.OPEN), counts)
  await page.waitForFunction(() => window.sent.includes('cf_agent_stream_resume_ack'))
  await page.evaluate(() => Object.defineProperty(document, 'hidden', {value:true, configurable:true}))
  await advance(600_000)
  await page.evaluate(() => {
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  assert.equal(await page.evaluate(() => window.sent.includes('cf_agent_chat_request_cancel')), false)
  pause.resolve()
  await pane.getByText('Review complete.').nth(3).waitFor()
  await ready()
  await verify(4)
  console.log('PASS simultaneous socket loss, live SDK replay and simulated background silence')

  await page.evaluate(() => { window.buffer = [] })
  await submit('slow', 'slow')
  await page.waitForFunction(() => window.buffer.some(raw => JSON.parse(raw).done))
  const release = () => page.evaluate(() => {
    window.fault = ''
    const socket = window.sockets.chat.at(-1)
    while (window.buffer.length) {
      const data = window.buffer.shift()
      socket.dispatchEvent(new MessageEvent('message', {data}))
      if (JSON.parse(data).body?.includes('"tool-output-available"')) break
    }
    return window.buffer.length
  })
  await advance(20_000)
  assert.ok(await release())
  await pane.locator('button[aria-expanded]').nth(4).waitFor()
  await advance(45_000)
  assert.equal(await button('Reconnect').count(), 0)
  assert.ok(await release())
  await advance(45_000)
  assert.equal(await button('Reconnect').count(), 0)
  while (await release()) {}
  await ready()
  await verify(5)
  console.log('PASS progressing stream longer than idle threshold')

  await submit('not delivered', 'unsent')
  await advance(31_000)
  await reconnect()
  await button('Restore previous input').click()
  assert.equal(await input.inputValue(), 'not delivered')
  await button('New chat').click()
  await button('Create and switch').click()
  await page.locator('dialog[open]').waitFor({state:'detached'})
  await ready()
  assert.equal(await input.inputValue(), '')
  assert.equal(await pane.getByText('Review complete.').count(), 0)
  await button('Chat history').click()
  await page.locator('dialog').getByRole('button', {name:/Default chat/}).click()
  await page.locator('dialog[open]').waitFor({state:'detached'})
  await ready()
  assert.equal(await input.inputValue(), 'not delivered')
  assert.equal(await pane.getByText('Review complete.').count(), 5)
  assert.equal(calls.length, 15)
  assert.deepEqual(errors, [])
  console.log('PASS dropped outbound frame, explicit input restore, session isolation')

  await page.evaluate(() => {
    window.sockets.chat.at(-1).dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({type:'cf_agent_chat_recovering', recovering:true}),
    }))
  })
  await advance(31_000)
  await pane.getByText(/No recent progress restoring/).waitFor()
  await reconnect()
  await ready()
  assert.equal(await input.inputValue(), 'not delivered')
  console.log('PASS recovery status without a follow-up frame')

  const editor = page.locator('.cm-content')
  await editor.focus()
  await page.evaluate(() => { window.blockSave = true; window.release = null })
  await page.keyboard.insertText('another edit')
  await submit('abandoned before save')
  await page.waitForFunction(() => !!window.release)
  await button('Close assistant').click()
  const writesBefore = await page.evaluate(() => window.sent.filter(t => t === 'cf_agent_use_chat_request').length)
  const saved = page.waitForResponse(r => r.request().method() === 'PUT')
  await page.evaluate(() => { window.blockSave = false; window.release() })
  assert.equal((await saved).status(), 200)
  await button('Open AI assistant').click()
  await ready()
  assert.equal(await input.inputValue(), 'abandoned before save')
  assert.equal(await page.evaluate(() => window.sent.filter(t => t === 'cf_agent_use_chat_request').length), writesBefore)
  assert.ok(await page.evaluate(() => window.sockets.chat.every(s => new URL(s.url).searchParams.has('sessionId'))))
  console.log('PASS unmount during save fences delivery and keeps the draft')

  pause = Promise.withResolvers()
  await submit('explicit stop')
  await pane.locator('button[aria-expanded]').nth(5).waitFor()
  await button('Stop').click()
  await page.waitForFunction(() => window.sent.includes('cf_agent_chat_request_cancel'))
  pause.resolve()
  await ready()
  assert.deepEqual(errors, [])
  console.log('PASS explicit stop sends cancellation')
} catch (error) {
  console.error(await pane.innerText({timeout:1000}).catch(() => ''), errors)
  throw error
} finally {
  pause?.resolve()
  await browser.close()
  server.closeAllConnections()
  server.close()
}
