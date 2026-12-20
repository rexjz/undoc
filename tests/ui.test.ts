import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { attachment, confirmSession, newPath, withDeadline, type DocumentFile } from '../src/web/api.ts'
import { Documents } from '../src/web/documents.ts'
import { claimReload } from '../src/web/recovery.tsx'

test('login rechecks a missing cookie once with a fresh same-origin read', async t => {
  const expected = { id: 'a', email: 'a@example.org' }
  const reads: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    reads.push(init.method + ' ' + url)
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.cache, 'no-store')
    return Response.json({ user: reads.length === 1 ? null : expected })
  })
  assert.deepEqual(await confirmSession(expected), expected)
  assert.deepEqual(reads, ['GET /api/me', 'GET /api/me'])
})

test('login reports a blocked cookie or a different account before entering a space', async t => {
  const expected = { id: 'a', email: 'a@example.org' }
  let user = null as typeof expected | null
  const read = t.mock.method(globalThis, 'fetch', async () => Response.json({ user }))
  await assert.rejects(confirmSession(expected), /Cookie/)
  assert.equal(read.mock.callCount(), 2)
  user = { id: 'b', email: 'b@example.org' }
  await assert.rejects(confirmSession(expected), /其他账号/)
  assert.equal(read.mock.callCount(), 3)
})

test('path entry normalizes Unicode, preserves explicit extensions and rejects traversal', () => {
  assert.equal(newPath(' 资料/草稿 ', false), '资料/草稿.md')
  assert.equal(newPath('Cafe\u0301/表.csv', false), 'Café/表.csv')
  assert.equal(newPath('笔记', true), '笔记')
  assert.equal(newPath('a.b/c', false), 'a.b/c.md')
  for (const path of ['../note', '/root', 'folder//a', 'folder/./a', 'folder\\a', ' ']) {
    assert.throws(() => newPath(path, false))
  }
})

test('attachment links keep filenames inside the Markdown label', () => {
  const url = '/api/spaces/1/assets/2'
  const file = new File([''], '[]\\a.png', { type: 'image/png' })
  assert.equal(attachment(url, file), '![\\[\\]\\\\a.png](<' + url + '>)')
  assert.equal(attachment(url, new File([''], '附件.pdf')), '[附件.pdf](<' + url + '>)')
})

function fixture(t: TestContext) {
  const storage = new Map<string, string>()
  // No actual timers or network. Each test decides exactly when each PUT resolves.
  const local = {
    window: { setTimeout() { return 0 } },
    sessionStorage: {
      getItem(key: string) { return storage.get(key) ?? null },
      setItem(key: string, value: string) { storage.set(key, value) },
      removeItem(key: string) { storage.delete(key) },
    },
  }
  for (const [name, value] of Object.entries(local)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  const file: DocumentFile = { path: '笔记.md', type: 'file', version: 1, mtimeMs: 1, content: '初稿' }
  const writes: { path: string; version: number; content: string }[] = []
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  const gate = { promise, resolve }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/tree')) return Response.json({ files: [file] })
    if (init.method === 'PUT') {
      const update = JSON.parse(String(init.body))
      writes.push(update)
      await gate.promise
      if (update.version !== file.version) return Response.json({ error: 'File version changed' }, { status: 409 })
      file.content = update.content
      file.version++
    }
    return Response.json(file)
  })
  const store = new Documents('space', 'user', true)
  return { file, gate, storage, store, writes }
}

test('a hung PUT releases the shared save lock and a late response cannot clear newer edits', async t => {
  const { gate, store, writes } = fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  await store.refresh()
  store.edit('first')
  const saving = store.save()
  store.edit('later')
  t.mock.timers.tick(20_000)
  assert.equal(await saving, false)
  assert.equal(store.snapshot().saving, false)
  assert.equal(store.snapshot().saveError, 'Request timed out.')
  gate.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.snapshot().file?.content, 'later')
  assert.equal(store.snapshot().dirty, true)
  assert.equal(await store.save(), false) // late write committed, CAS catches it
  assert.equal(writes.length, 2)
  assert.equal(store.snapshot().conflict, true)
})

test('a suspended timer cannot let a late save through the send gate', async t => {
  t.mock.timers.enable({ apis: ['Date'] })
  const saving = withDeadline(async () => true, 20_000)
  t.mock.timers.tick(20_001)
  await assert.rejects(saving, /timed out/)
})

test('typing during a save serializes two writes with the correct base versions', async t => {
  const { file, gate, store, writes } = fixture(t)
  await store.refresh()
  store.edit('新内容')
  const saving = store.save()
  store.edit('新内容继续')
  assert.equal(store.save(), saving)
  assert.equal(writes.length, 1)
  gate.resolve()
  assert.equal(await saving, true)
  assert.deepEqual(writes.map(write => [write.version, write.content]), [[1, '新内容'], [2, '新内容继续']])
  assert.equal(file.content, '新内容继续')
  assert.equal(store.snapshot().file?.version, 3)
  assert.equal(store.snapshot().dirty, false)
})

test('stale chunks never reload dirty or offline tabs and never loop if storage fails', t => {
  fixture(t)
  const now = Date.now()
  assert.equal(claimReload(false, true, now), false)
  assert.equal(claimReload(true, false, now), false)
  assert.equal(claimReload(true, true, now), true)
  assert.equal(claimReload(true, true, now + 1), false)
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('blocked') } })
  assert.equal(claimReload(true, true, now + 121_000), false)
})

test('conflict during save survives navigation attempts and reload without overwriting remote text', async t => {
  const { file, gate, store, writes } = fixture(t)
  await store.refresh()
  store.edit('本地')
  const saving = store.save()
  file.version++
  file.content = '远端'
  gate.resolve()
  assert.equal(await saving, false)
  assert.equal(store.snapshot().conflict, true)
  assert.equal(await store.open('其他.md'), false)
  const reloaded = new Documents('space', 'user', true)
  await reloaded.refresh()
  assert.equal(reloaded.snapshot().file?.content, '本地')
  assert.equal(reloaded.snapshot().conflict, true)
  assert.equal(file.content, '远端')
  assert.equal(writes.length, 1)
  const other = new Documents('space', 'other user', true)
  await other.refresh()
  assert.equal(other.snapshot().file?.content, '远端')
})

test('live refresh updates clean files and protects dirty ones, including viewer restrictions', async t => {
  const { file, store, writes } = fixture(t)
  await store.refresh()
  file.version++
  file.content = '同步内容'
  await store.refresh()
  assert.equal(store.snapshot().file?.content, '同步内容')
  store.edit('草稿')
  file.version++
  await store.refresh()
  assert.equal(store.snapshot().file?.content, '草稿')
  assert.equal(await store.save(), false)
  const viewer = new Documents('space', 'user', false)
  await viewer.refresh()
  viewer.edit('只读')
  await viewer.save()
  assert.equal(viewer.snapshot().file?.content, '同步内容')
  assert.deepEqual(writes, [])
})
