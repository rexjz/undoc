// Requires the prepared kernel and local R2 toolchain. In a separate terminal:
// pnpm exec wrangler dev --local --config tests/sandbox/wrangler.jsonc --port 19924 --inspector-port 19925 --persist-to "$PWD/.wrangler/state"
// pnpm exec node --test tests/sandbox.local.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'

async function run(name) {
  const origin = 'http://127.0.0.1:' + Number(process.env.TEST_PORT || 19924)
  const response = await fetch(origin + '/' + name, { signal: AbortSignal.timeout(26000), redirect: 'error' })
  assert.equal(response.status, 200, name)
  const { result, elapsed, changes, official, assets, events, batches } = await response.json()
  assert.equal(official, 'official\n')
  const drafts = Object.fromEntries(changes.map(c => [c.path, c.after]))
  return { result, elapsed, drafts, assets, events, batches }
}

test('real 9p edit, mkdir, move, delete, existing draft and official file isolation', async () => {
  const { result, drafts, events } = await run('edit')
  assert.equal(events, 1)
  assert.deepEqual(result, { exitCode: 0, stdout: 'draft\nrevised\n', stderr: '' })
  assert.deepEqual(drafts, {
    'note.md': 'revised\n', 'delete.md': null, 'old.md': null,
    'nested/new.md': 'created\n', 'moved.md': 'official\n',
  })
})

test('guest networking, read-only verified tools, bash and sh fallback', async () => {
  const { result } = await run('read')
  assert.match(result.stdout, /^draft\n/)
  assert.match(result.stdout, /\/workspace\nshell=\d/)
  assert.deepEqual(result.stdout.match(/\b\w+:/g), ['lo:'])
  assert.equal((await run('fallback')).result.stdout, 'shell=sh')
  assert.equal((await run('tools')).result.stdout, '42\ndraft\n43\n44\n')
  for (const name of ['symlink', 'readonly', 'binary', 'failure', 'conflict']) {
    const { result, drafts } = await run(name)
    assert.notEqual(result.exitCode, 0, name)
    assert.deepEqual(drafts, { 'note.md': 'draft\n' })
  }
})

test('Typst produces an attachment and a staged link, leaving SQLite free of PDF data', async () => {
  const { result, assets, drafts, events } = await run('pdf')
  assert.equal(result.exitCode, 0, result.stderr)
  assert.equal(events, 1)
  assert.equal(assets.length, 1)
  const [pdf] = assets
  assert.match(pdf.url, /^\/api\/spaces\/[a-f0-9-]+\/assets\/[a-f0-9-]+$/)
  assert.equal(pdf.name, '文档.pdf')
  assert.equal(pdf.type, 'application/pdf')
  assert.equal(pdf.magic, '%PDF-')
  assert.ok(pdf.size > 1024)
  assert.equal(result.stdout.trim(), pdf.url)
  assert.equal(drafts['文档.pdf.md'], '[文档.pdf](' + pdf.url + ')\n')
  assert.equal(drafts['文档.pdf'], undefined)
})

test('conflict after Typst compilation preserves prior drafts without notification or orphan PDF', async () => {
  const { result, assets, drafts, events, batches } = await run('pdfConflict')
  assert.equal(result.exitCode, 126)
  assert.deepEqual(batches, [['note.md', 'report.typ', 'report.pdf.md', 'taken.md']])
  assert.equal(events, 0)
  assert.deepEqual(drafts, { 'note.md': 'draft\n' })
  assert.deepEqual(assets, [])
})

test('invocations serialize and a background guest cannot keep the shell alive', async () => {
  const { result, drafts } = await run('concurrent')
  assert.equal(result[0].exitCode, 0)
  assert.equal(result[1].stdout, 'first\n')
  assert.equal(drafts['note.md'], 'second\n')
  assert.equal((await run('detached')).result.stdout, 'done\n')
  const { result: queued } = await run('queued')
  assert.equal(queued.cancelled, 'AbortError')
  assert.ok(queued.delay < 500)
  assert.equal(queued.first.exitCode, 0)
  assert.equal(queued.third.stdout, 'first\n')
})

test('both pipes stop infinite producers at their byte limit', async () => {
  for (const pipe of ['stdout', 'stderr']) {
    const { result, elapsed, drafts } = await run(pipe)
    assert.equal(result.exitCode, 125)
    assert.match(result.stderr, new RegExp(pipe + ' limit exceeded'))
    assert.ok(Buffer.byteLength(result.stdout) <= 8000)
    assert.ok(Buffer.byteLength(result.stderr) <= 8000)
    assert.ok(elapsed < 5000)
    assert.deepEqual(drafts, { 'note.md': 'draft\n' })
  }
})

test('abort and hard deadline stop CPU-bound loops without publishing partial edits', async () => {
  const cancelled = await run('abort')
  assert.equal(cancelled.result.error, 'AbortError')
  assert.ok(cancelled.elapsed < 3000)
  assert.deepEqual(cancelled.drafts, { 'note.md': 'draft\n' })
  const timedOut = await run('timeout')
  assert.equal(timedOut.result.exitCode, 124)
  assert.match(timedOut.result.stderr, /timed out/)
  assert.ok(timedOut.elapsed >= 14900 && timedOut.elapsed < 18000)
  assert.deepEqual(timedOut.drafts, { 'note.md': 'draft\n' })
})
