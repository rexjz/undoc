import { strict as assert } from 'node:assert'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { DocumentStore } from '../src/worker/documents.ts'
import { schema } from '../src/worker/documents/schema.ts'

// Real SQLite, including FTS5, constraints and rollback. Adapt only the DO cursor
// and transaction interfaces, with the same connection reused on simulated wake.
function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const storage = {
    sql: {
      exec(sql: string, ...args: SQLInputValue[]) {
        if (sql === schema) return db.exec(sql)
        const rows = db.prepare(sql).all(...args).map(row => ({ ...row }))
        return Object.assign(rows, {
          toArray: () => [...rows],
          one: () => {
            assert.equal(rows.length, 1)
            return rows[0]
          },
        })
      },
    },
    transactionSync<T>(fn: () => T) {
      db.exec('BEGIN')
      try {
        const result = fn()
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  } as unknown as DurableObjectStorage
  let events = 0
  const wake = () => new DocumentStore(storage, () => { events++ })
  const store = wake()
  const request = (route: string, method = 'GET', body?: unknown, role = 'editor', space = 'abc') =>
    store.handle(new Request('https://example.test/api/spaces/abc/docs/' + route, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        'content-type': 'application/json',
        'x-undoc-role': role, 'x-undoc-user': 'user', 'x-undoc-space': space,
      },
    }))
  return { store, db, wake, request, events: () => events }
}

const conflict = { status: 409 }
const invalid = { status: 400 }

test('HTTP CRUD, metadata, empty directories, stale saves and delete/recreate ABA', async t => {
  const { request, store, events } = fixture(t)
  const path = 'notes/a %.md'
  const read = 'file?path=' + encodeURIComponent(path)
  const create = { path, content: 'abc', version: 0 }
  const first = await request('file', 'PUT', create)
  assert.equal(first.status, 200)
  const file = await first.json()
  assert.deepEqual(file, { ...create, version: 1, type: 'file', mtimeMs: file.mtimeMs })
  assert.deepEqual(await (await request(read)).json(), file)
  assert.deepEqual(await (await request('tree')).json(), { files: await store.list() })
  assert.equal((await store.read('notes'))?.type, 'dir')
  assert.equal((await request('file', 'PUT', create)).status, 409)
  assert.equal((await request('file?path=notes&version=1', 'DELETE')).status, 409)
  const results = await Promise.all(['one', 'two'].map(content =>
    request('file', 'PUT', { ...create, content, version: 1 })))
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  assert.equal((await request(read + '&version=1', 'DELETE')).status, 409)
  assert.equal((await request(read + '&version=2', 'DELETE')).status, 200)
  assert.equal((await request(read)).status, 404)
  assert.equal((await store.save(path, '', 0)).version, 3)
  await assert.rejects(store.remove(path, 1), conflict)
  assert.equal(events(), 4)
  await store.remove(path, 3)
  await store.remove('notes', 1)
  assert.deepEqual(await store.list(), [])
})

test('directory boundaries are literal and case sensitive', async t => {
  const { store } = fixture(t)
  await store.save('A%_', '', 0, 'dir')
  await store.save('a%_/c', 'hi', 0)
  await store.save('Axx/c', 'hi', 0)
  await store.remove('A%_', 1)
  await assert.rejects(store.save('a%_', 'file', 1), conflict)
  await assert.rejects(store.save('Axx/c/child', 'oops', 0), conflict)
  await assert.rejects(store.stage('run', 'Axx', 'dir'), conflict)
  await assert.rejects(store.stage('run', 'Axx/c/k', 'bad'), conflict)
  await store.stage('run', 'p/q', '')
  await assert.rejects(store.stage('run', 'p', 'parent'), conflict)
  assert.equal((await store.read('p', 'run'))?.type, 'dir')
  assert.equal((await store.list('run')).find(x => x.path === 'p')?.version, 0)
})

test('official and staged FTS search across scripts, prefix, quotes and literal punctuation', async t => {
  const { store, request } = fixture(t)
  await store.save('文档/计划.md', 'Café résumé Привет Καλημέρα 你好世界，这是知识库测试。今日は晴れ 한국어문서 🌎', 0)
  for (const query of ['cafe resu', 'ПРИВЕТ', 'καλημέρα', '世界', '知识库', '识', '计划',
    '今日は', '한국어', '🌎', '文档']) {
    const results = await store.search(query)
    assert.equal(results[0]?.path, '文档/计划.md', query)
    assert.match(results[0].snippet, /你好世界/)
  }
  for (const query of ['"* OR 1 --', 'NOT (*)', '(', '"', '', 'x" NEAR y', '计划 OR nonexistent']) {
    assert.deepEqual(await store.search(query), [])
  }
  await store.stage('run', '文档/计划.md', '安全审核')
  await store.stage('run', 'new', 'security')
  assert.deepEqual(await store.search('世界', 'run'), [])
  assert.deepEqual(await store.search('安全'), [])
  assert.equal((await store.search('世界', 'other')).length, 1)
  assert.equal((await store.search('审核', 'run')).length, 1)
  assert.equal((await store.search('security', 'run')).length, 1)
  assert.deepEqual(await (await request('search?q=security')).json(), { results: [] })
  await store.stage('run', '文档/计划.md', null)
  assert.deepEqual(await store.search('审核', 'run'), [])
  await store.freeze('run')
  await store.commit('run', 'delete and create')
  assert.equal((await store.search('security')).length, 1)
  assert.deepEqual(await store.search('世界'), [])
})

test('diff captures the initial base, overlay is isolated, approval freezes exact batch across restarts', async t => {
  const { store, wake, request } = fixture(t)
  await store.save('a', 'initial', 0)
  await store.save('b', 'gone', 0)
  await store.stage('run', 'a', 'temp')
  await store.stage('run', 'a', 'approved')
  await store.stage('run', 'b', null)
  await store.stage('run', 'new', '')
  await assert.rejects(store.commit('run', 'too soon'), conflict)
  await assert.rejects(store.stage('another', 'a', 'oops'), conflict)
  assert.equal((await store.read('a'))?.content, 'initial')
  assert.equal((await store.read('a', 'run'))?.content, 'approved')
  assert.equal(await store.read('b', 'run'), null)
  assert.deepEqual((await store.list('run')).map(x => x.path), ['a', 'new'])
  const changes = [
    { path: 'a', runId: 'run', baseVersion: 1, before: 'initial', after: 'approved' },
    { path: 'b', runId: 'run', baseVersion: 1, before: 'gone', after: null },
    { path: 'new', runId: 'run', baseVersion: 0, before: null, after: '' },
  ]
  assert.deepEqual(await store.changes('run'), changes)
  assert.deepEqual(await (await request('changes?runId=run')).json(), { changes })
  await store.freeze('run')
  const restored = wake()
  await restored.freeze('run')
  await assert.rejects(restored.stage('run', 'a', 'swapped'), conflict)
  await assert.rejects(restored.stage('run', 'later', 'added'), conflict)
  await assert.rejects(restored.stage('run', 'new', null), conflict)
  await assert.rejects(restored.commit('run', 'bad selection', ['a', 'a']), conflict)
  await assert.rejects(restored.commit('run', 'unknown path', ['q']), conflict)
  await assert.rejects(restored.commit('run', 'empty selection', []), invalid)
  assert.deepEqual(await restored.changes(), changes)
  await restored.commit('run', 'reviewed', ['a', 'b'])
  assert.equal((await restored.read('a'))?.content, 'approved')
  assert.equal(await restored.read('b'), null)
  assert.equal(await restored.read('new'), null)
  assert.deepEqual(await restored.changes(), [])
  assert.equal((await restored.history())[0].author, 'agent')
  await assert.rejects(restored.commit('run', 'replay'), conflict)
  await assert.rejects(restored.stage('run', 'x', 'reuse'), conflict)
})

test('last-path conflict rolls back files, index, blobs, history and notifications', async t => {
  const { store, db, events } = fixture(t)
  await store.save('z', 'baseline', 0)
  await store.stage('r', 'first/a', 'unapproved')
  await store.stage('r', 'z', 'robot')
  await store.freeze('r')
  await store.save('z', 'human', 1)
  const history = await store.history()
  const before = events()
  await assert.rejects(store.commit('r', 'failure'), conflict)
  assert.deepEqual(await store.history(), history)
  assert.equal(events(), before)
  assert.deepEqual((await store.list()).map(x => x.path), ['z'])
  assert.equal((await store.read('z'))?.content, 'human')
  assert.deepEqual(await store.search('unapproved'), [])
  assert.equal((await store.search('unapproved', 'r')).length, 1)
  assert.equal((await store.changes())[1].before, 'baseline')
  assert.equal(db.prepare('SELECT count(*) AS n FROM blobs').get()?.n, 2)
  await store.reject('r')
  assert.deepEqual(await store.changes(), [])
})

test('concurrent edits before staging and intervening create/delete invalidate stale drafts', async t => {
  const { store } = fixture(t)
  await store.save('a', 'one', 0)
  await store.read('a', 'stale')
  await store.save('a', 'two', 1)
  await assert.rejects(store.stage('stale', 'a', 'three'), conflict)
  await store.stage('r', 'b', 'new')
  await store.save('b', 'transient', 0)
  await store.remove('b', 1)
  await store.freeze('r')
  await assert.rejects(store.commit('r', 'stale create'), conflict)
  await store.reject('r')
  await store.stage('fresh', 'a', 'three')
  await store.freeze('fresh')
  await store.save('unrelated', 'no conflict', 0)
  await store.commit('fresh', 'success')
  assert.equal((await store.read('a'))?.content, 'three')
})
