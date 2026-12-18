import { strict as assert } from 'node:assert'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { DocumentStore } from '../src/worker/documents.ts'
import { schema } from '../src/worker/documents/schema.ts'

// Real SQLite, including FTS5, constraints and rollback. Adapt only the DO cursor
// and transaction interfaces, with the same connection reused on simulated wake.
function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  let transactions = 0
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
      transactions++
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
  return { store, db, wake, request, events: () => events, transactions: () => transactions }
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
  const file = await first.json() as { mtimeMs: number }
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
  await assert.rejects(restored.reject('run', ['a']), conflict)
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

test('restore is head-guarded and preserves historic revisions, empty directories, index and pending diffs', async t => {
  const { store, db, request } = fixture(t)
  await store.save('empty', '', 0, 'dir')
  await store.save('notes/t', 'original', 0)
  await store.save('other', 'original', 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM blobs').get()?.n, 2)
  const target = (await store.history())[0].id
  await store.remove('empty', 1)
  await store.save('empty', 'switch type', 0)
  await store.save('notes/t', 'newtext', 1)
  await store.remove('other', 1)
  await store.save('extra/a', 'additional', 0)
  await store.stage('r', 'notes/t', 'pending')
  await store.freeze('r')
  const { commits } = await (await request('history')).json() as { commits: { id: string }[] }
  const head = commits[0].id
  assert.equal((await request('restore', 'POST', { id: target, head: target })).status, 409)
  assert.equal((await request('restore', 'POST', { id: 'missing', head })).status, 404)
  assert.equal((await request('restore', 'POST', { id: target, head })).status, 200)
  assert.deepEqual((await store.list()).map(e => [e.path, e.type, e.version]), [
    ['empty', 'dir', 3], ['notes', 'dir', 1], ['notes/t', 'file', 3], ['other', 'file', 2],
  ])
  assert.equal((await store.read('notes/t'))?.content, 'original')
  assert.equal((await store.search('original')).length, 2)
  assert.deepEqual(await store.search('newtext'), [])
  assert.equal((await store.changes('r'))[0].before, 'newtext')
  await assert.rejects(store.commit('r', 'obsolete'), conflict)
  assert.equal((await store.history()).length, commits.length + 1)
  const latest = (await store.history())[0].id
  assert.equal((await store.history(latest))[0].id, head)
  await store.restore(head, latest)
  assert.equal((await store.read('notes/t'))?.content, 'newtext')
  assert.equal((await store.read('empty'))?.content, 'switch type')
  assert.equal(await store.read('other'), null)
  await assert.rejects(store.save('notes/t', 'stale', 2), conflict)
})

test('committing a draft cannot resurrect a directory deleted during review', async t => {
  const { store } = fixture(t)
  await store.save('folder', '', 0, 'dir')
  await store.stage('run', 'folder/note', 'pending')
  await store.freeze('run')
  await store.remove('folder', 1)
  await assert.rejects(store.commit('run', 'create child'), conflict)
  assert.deepEqual(await store.list(), [])
  assert.equal((await store.changes('run')).length, 1)
  await store.reject('run')
})

test('export streams a single official snapshot even if mutations interleave', async t => {
  const { store, request } = fixture(t)
  assert.deepEqual(await store.export().json(), { files: [] })
  await store.save('a', 'old', 0)
  await store.save('sub/文档.md', '中文\n"quotes"', 0)
  await store.save('z', 'end', 0)
  const files = await Promise.all((await store.list()).map(e => store.read(e.path)))
  await store.stage('r', 'preview', 'pending')
  const response = await request('export', 'GET', undefined, 'viewer')
  assert.match(response.headers.get('content-disposition') ?? '', /attachment/)
  await store.save('middle', 'added', 0)
  await store.save('sub/文档.md', 'new', 1)
  await store.remove('z', 1)
  assert.deepEqual(await response.json(), { files })
})

test('abandoned and partially rejected runs release reservations and cannot be reused', async t => {
  const { store, wake } = fixture(t)
  await store.stage('a', 'x', 'foo')
  await store.stage('a', 'y', 'bar')
  await store.stage('b', 'z', 'baz')
  await store.reject('a', ['x'])
  assert.equal((await store.changes()).length, 2)
  await store.stage('b', 'x', 'replace')
  await store.reject('a')
  await store.reject('a')
  await store.reject('never-started')
  await assert.rejects(wake().stage('a', 'y', 'oops'), conflict)
  await assert.rejects(store.stage('never-started', 'y', 'oops'), conflict)
  assert.deepEqual(await store.search('bar', 'a'), [])
  await store.stage('b', 'z', null)
  await store.stage('b', 'x', null)
  assert.deepEqual(await store.changes(), [])
  await assert.rejects(store.freeze('b'), conflict)
  await store.save('x', 'real', 0)
  await store.stage('c', 'x', 'edited')
  await store.stage('c', 'x', 'real')
  assert.deepEqual(await store.changes(), [])
})

test('only authorized space members can read, and only editors may mutate or view drafts', async t => {
  const { store, request } = fixture(t)
  assert.equal((await store.handle(new Request('https://test/api/spaces/abc/docs/tree'))).status, 403)
  assert.equal((await request('tree', 'GET', undefined, 'owner', 'another')).status, 403)
  assert.equal((await request('tree', 'GET', undefined, 'guest')).status, 403)
  assert.equal((await request('tree', 'GET', undefined, 'viewer')).status, 200)
  assert.equal((await request('changes', 'GET', undefined, 'viewer')).status, 403)
  for (const [route, method] of [['file', 'PUT'], ['file', 'DELETE'], ['restore', 'POST']]) {
    assert.equal((await request(route, method, {}, 'viewer')).status, 403)
  }
  for (const route of ['commit', 'stage', 'reject', 'freeze', 'ws']) {
    assert.equal((await request(route, 'POST', {}, 'owner')).status, 404)
  }
  assert.equal((await request('tree', 'POST', {})).status, 405)
  assert.deepEqual(await store.history(), [])
})

test('invalid and oversized inputs fail before writing and expose safe JSON errors', async t => {
  const { store, request, events } = fixture(t)
  for (const path of ['', '.', '..', '/path', 'a//b', 'x/', 'a/./b', 'a/../b', 'a\\b', 'C:/foo',
    '\0', 'a\nb', '\ud800', 'e\u0301', ' '.repeat(2), 'x'.repeat(256), '中'.repeat(86), 'a/'.repeat(64) + 'b']) {
    await assert.rejects(store.save(path, 'content', 0), invalid)
    await assert.rejects(store.stage('run', path, 'content'), invalid)
    const error = await request('file', 'PUT', { path, content: 'content', version: 0 })
    assert.equal(error.status, 400)
    assert.deepEqual(Object.keys(await error.json() as object), ['error'])
  }
  for (const body of [{}, [], null, { version: -1 }, { version: 1.5 }, { version: '0' },
    { version: 2 ** 53 }, { content: null }, { content: 'x\0' }, { type: 'dir' }, { type: 'link' }]) {
    const data = body && Object.keys(body).length ? { path: 'x', content: 'value', version: 0, ...body } : body
    assert.equal((await request('file', 'PUT', data)).status, 400)
  }
  for (const version of ['0', 'undefined', '1.2', '1e4', '0x1', '99999999999999999999999']) {
    assert.equal((await request('file?path=x&version=' + version, 'DELETE')).status, 400)
  }
  await assert.rejects(store.stage('', 'x', 'a'), invalid)
  await assert.rejects(store.search('a'.repeat(257)), invalid)
  await assert.rejects(store.stage('ok', 'x', '汉'.repeat(180000)), { status: 413 })
  const malformed = (body: string | Uint8Array<ArrayBuffer>, type = 'application/json') =>
    store.handle(new Request('https://example.test/api/spaces/abc/docs/file', {
      method: 'PUT',
      headers: { 'x-undoc-user': 'u', 'x-undoc-role': 'owner', 'x-undoc-space': 'abc', 'content-type': type },
      body,
    }))
  assert.equal((await malformed('{')).status, 400)
  assert.equal((await malformed(new Uint8Array([0xff]))).status, 400)
  assert.equal((await malformed('{}', 'text/plain')).status, 415)
  assert.equal((await malformed(' '.repeat(4 * 1024 * 1024))).status, 413)
  assert.equal(events(), 0)
  assert.deepEqual(await store.list(), [])
})

test('stageBatch synchronously applies edits and tombstones in one transaction and notification', async t => {
  const { store, events, transactions, db } = fixture(t)
  await store.save('remove', 'original', 0)
  await store.stage('run', 'old', 'earlier draft')
  const count = transactions()
  const notified = events()
  store.stageBatch('run', new Map([
    ['folder/new', 'earlier draft'], ['old', null], ['remove', null], ['text', 'new text'],
  ]))
  assert.equal(transactions(), count + 1)
  assert.equal(events(), notified + 1)
  assert.equal(db.prepare('SELECT count(*) AS n FROM staging_files').get()?.n, 3)
  assert.deepEqual((await store.changes()).map(c => [c.path, c.after]), [
    ['folder/new', 'earlier draft'], ['remove', null], ['text', 'new text'],
  ])
  assert.equal((await store.search('earlier', 'run'))[0].path, 'folder/new')
  assert.equal((await store.read('remove'))?.content, 'original')
  assert.equal(await store.read('remove', 'run'), null)
  assert.equal((await store.history()).length, 1)
  await store.freeze('run')
  assert.throws(() => store.stageBatch('run', new Map([['text', 'swapped']])), conflict)
  assert.equal((await store.read('text', 'run'))?.content, 'new text')
  assert.equal(events(), notified + 1)
})

test('failed batches restore prior draft rows and FTS data without observers seeing partial state', async t => {
  const { store, events, transactions, db } = fixture(t)
  await store.save('stale', 'base', 0)
  await store.stage('run', 'a', 'earlier')
  await store.stage('other', 'reserved', 'private')
  await store.save('stale', 'human', 1)
  const original = db.prepare('SELECT * FROM staging_files ORDER BY path').all()
  const notified = events()
  for (const [last, status] of [['stale', 409], ['reserved', 409], ['../bad', 400], ['x/file', 409]] as const) {
    const count = transactions()
    assert.throws(() => store.stageBatch('run', new Map([
      ['a', 'changed'], ['x', 'new'], [last, 'bad'],
    ])), { status })
    assert.equal(transactions(), count + 1)
    assert.equal(events(), notified)
    assert.deepEqual(db.prepare('SELECT * FROM staging_files ORDER BY path').all(), original)
    assert.equal((await store.search('earlier', 'run'))[0].path, 'a')
    assert.deepEqual(await store.search('changed', 'run'), [])
    assert.deepEqual(await store.search('new', 'run'), [])
  }
})

test('review size limit is transactional and cleanup releases capacity', async t => {
  const { store } = fixture(t)
  const full = 'a'.repeat(512 * 1024)
  for (const path of ['a', 'b', 'c', 'd']) await store.stage('r', path, full)
  await assert.rejects(store.stage('q', 'e', 'x'), { status: 413 })
  // A move at capacity is valid regardless of the order of its two entries.
  store.stageBatch('r', new Map([['moved', full], ['a', null]]))
  assert.equal(await store.read('a', 'r'), null)
  assert.throws(() => store.stageBatch('r', new Map([
    ['moved', 'replacement'], ['large', full],
  ])), { status: 413 })
  assert.equal((await store.read('moved', 'r'))?.content.length, full.length)
  assert.equal(await store.read('large', 'r'), null)
  assert.equal((await store.changes('r')).length, 4)
  await store.reject('r')
  await store.stage('q', 'e', 'x')
  assert.equal((await store.changes('q')).length, 1)
})
