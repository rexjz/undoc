import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkspaceFs, type Workspace } from '../src/worker/sandbox/workspace.ts'
import { publish } from '../src/worker/sandbox/publish.ts'

const utf8 = new TextEncoder()
const read = { read: true, write: false, truncate: false, append: false }
const append = { ...read, write: true, append: true }
const decode = (bytes?: Uint8Array | null) => new TextDecoder().decode(bytes ?? undefined)

async function fixture() {
  const files = new Map([['a', 'initial draft'], ['b', 'untouched']])
  const reads: string[] = []
  const workspace: Workspace = {
    list: async () => [...files.keys()].map(path => ({ path, type: 'file', version: 1, mtimeMs: 1 })),
    read: async path => {
      reads.push(path)
      return files.has(path)
        ? { path, content: files.get(path)!, type: 'file', version: 1, mtimeMs: 1 } : null
    },
    stage: async () => assert.fail('guest changes must always be staged together'),
    stageBatch(edits) {
      for (const [path, content] of edits) {
        if (content === null) files.delete(path)
        else files.set(path, content)
      }
    },
  }
  const objects = new Map<string, { bytes: Uint8Array; options: R2PutOptions }>()
  const bucket = {
    async put(key: string, bytes: Uint8Array, options: R2PutOptions) {
      objects.set(key, { bytes, options })
      return { key }
    },
    async delete(keys: string[]) {
      for (const key of keys) objects.delete(key)
    },
  } as unknown as R2Bucket
  const controller = new AbortController()
  const fs = await WorkspaceFs.load(workspace, controller.signal)
  const flush = () => publish(fs, workspace, bucket, 'space', controller.signal)
  return { fs, workspace, reads, files, objects, flush, controller, bucket }
}

test('9p reads only accessed file bodies, coalesces UTF-8 writes and preserves inode identity', async () => {
  const { fs, reads, flush, files } = await fixture()
  assert.deepEqual(fs.readdir('/').map(e => e.name), ['a', 'b'])
  assert.equal(reads.length, 0)
  const [first, second] = await Promise.all([fs.open('/a', read), fs.open('/a', append)])
  assert.deepEqual(reads, ['a'])
  fs.mkdir('/temp', 0o755)
  fs.rename('/a', '/temp/new')
  fs.rename('/temp', '/folder')
  const bytes = utf8.encode('你好')
  await second.write!(0, bytes.subarray(0, 1))
  await second.write!(0, bytes.subarray(1))
  assert.equal(decode(await first.read(0, 200)), 'initial draft你好')
  assert.equal((await first.getattr!()).ino, (await fs.getattr('/folder/new')).ino)
  assert.equal(files.get('a'), 'initial draft')
  await flush()
  assert.equal(files.get('folder/new'), 'initial draft你好')
  assert.ok(!files.has('a'))
  assert.ok(!reads.includes('b'))
})

test('unlinked open handles and replaced inodes cannot resurrect stale content', async () => {
  const { fs, files, flush } = await fixture()
  const old = await fs.open('/a', append)
  const replacement = fs.create('/tmp', 0o600)
  await replacement.write!(0, utf8.encode('new value'))
  fs.rename('/tmp', '/a')
  await old.write!(0, utf8.encode('stale'))
  const scratch = fs.create('/scratch', 0o600)
  fs.remove('/scratch', false)
  await scratch.write!(0, utf8.encode('unlinked'))
  await flush()
  assert.equal(files.get('a'), 'new value')
  assert.equal(files.size, 2)
})

test('no traversal, links, type confusion or unbounded sparse allocations', async () => {
  const { fs, flush } = await fixture()
  for (const path of ['a', '/..', '/../a', '/bad/./name', '/a\\b', '//x', '/x\0y']) {
    assert.throws(() => fs.create(path, 0o600), { code: 'EINVAL' })
  }
  assert.ok(!('symlink' in fs) && !('link' in fs))
  assert.throws(() => fs.create('/a/x', 0o600), { code: 'ENOTDIR' })
  fs.mkdir('/d', 0o755)
  fs.create('/d/file', 0o600)
  assert.throws(() => fs.remove('/d', true), { code: 'ENOTEMPTY' })
  assert.throws(() => fs.rename('/d', '/d/sub'), { code: 'EINVAL' })
  assert.throws(() => fs.rename('/a', '/d'), { code: 'EISDIR' })
  const h = fs.create('/sparse', 0o600)
  assert.throws(() => h.write!(2 ** 32, new Uint8Array(1)), { code: 'EFBIG' })
  await assert.rejects(flush(), /limit/)
})

test('invalid UTF-8, binary data and oversize text cannot cause partial staging', async () => {
  for (const bytes of [new Uint8Array([0xff]), new Uint8Array([0]), new Uint8Array(524289).fill(65)]) {
    const { fs, files, flush } = await fixture()
    fs.remove('/a', false)
    await fs.create('/new', 0o644).write!(0, utf8.encode('ok'))
    await fs.create('/bad', 0o644).write!(0, bytes)
    await assert.rejects(flush())
    assert.equal(files.get('a'), 'initial draft')
    assert.ok(!files.has('new'))
  }
})

test('PDF publication never overwrites existing Markdown, and escapes Markdown labels', async () => {
  const { fs, files, flush, objects } = await fixture()
  const name = 'x](bad).pdf'
  const bytes = utf8.encode('%PDF-1.7\npayload\n%%EOF')
  await fs.create('/' + name, 0o644).write!(0, bytes)
  files.set(name + '.md', 'my note')
  const [url] = await flush()
  assert.match(url, /^\/api\/spaces\/space\/assets\/[a-f0-9-]{36}$/)
  const asset = objects.get(url.slice(5))!
  assert.deepEqual(asset.bytes, bytes)
  assert.equal(asset.options.customMetadata?.filename, encodeURIComponent(name))
  assert.equal(files.get(name + '.md'), 'my note')
  assert.ok([...files.values()].includes('[x\\](bad).pdf](' + url + ')\n'))
})

test('a failed batch includes all edits and cleans up every PDF upload', async () => {
  const { fs, files, flush, objects, workspace, bucket } = await fixture()
  await (await fs.open('/a', append)).write!(0, utf8.encode(' changed'))
  fs.remove('/b', false)
  await fs.create('/report.pdf', 0o600).write!(0, utf8.encode('%PDF-1.7\n%%EOF'))
  await fs.create('/extra.pdf', 0o600).write!(0, utf8.encode('%PDF-1.7\n%%EOF'))
  fs.create('/reserved', 0o600)
  let batches = 0
  let deletions = 0
  const remove = bucket.delete.bind(bucket)
  bucket.delete = async keys => {
    if (++deletions === 1) throw new Error('Temporary R2 failure')
    return remove(keys)
  }
  workspace.stageBatch = edits => {
    batches++
    assert.equal(objects.size, 2)
    assert.equal(edits.size, 5)
    assert.equal(edits.get('a'), 'initial draft changed')
    assert.equal(edits.get('b'), null)
    assert.equal(edits.get('reserved'), '')
    assert.match(edits.get('report.pdf.md')!, /\/assets\//)
    assert.match(edits.get('extra.pdf.md')!, /\/assets\//)
    throw new Error('reserved')
  }
  await assert.rejects(flush(), /reserved/)
  assert.equal(batches, 1)
  assert.equal(deletions, 2)
  assert.equal(files.get('a'), 'initial draft')
  assert.ok(!files.has('report.pdf.md'))
  assert.equal(objects.size, 0)
})

test('an interrupted PDF upload never stages and cleans up even an ambiguous PUT', async () => {
  for (const event of ['abort', 'error']) {
    const { fs, workspace, bucket, flush, objects, controller } = await fixture()
    for (const name of ['a.pdf', 'b.pdf']) {
      await fs.create('/' + name, 0o600).write!(0, utf8.encode('%PDF-1.7\n%%EOF'))
    }
    workspace.stageBatch = () => assert.fail('upload was interrupted')
    const put = bucket.put.bind(bucket)
    bucket.put = (async (...args: Parameters<R2Bucket['put']>) => {
      const object = await put(...args)
      if (objects.size === 2) {
        if (event === 'error') throw new Error('PUT failed')
        controller.abort()
      }
      return object
    }) as R2Bucket['put']
    await assert.rejects(flush(), event === 'abort' ? { name: 'AbortError' } : /PUT failed/)
    assert.equal(objects.size, 0)
  }
})

test('an aborted workspace stops accepting guest changes', async () => {
  const { fs, files, flush, controller } = await fixture()
  const handle = fs.create('/partial', 0o644)
  controller.abort()
  assert.throws(() => handle.write!(0, utf8.encode('ignored')), { name: 'AbortError' })
  await assert.rejects(flush(), { name: 'AbortError' })
  assert.ok(!files.has('partial'))
})
