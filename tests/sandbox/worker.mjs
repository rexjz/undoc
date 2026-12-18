import { DurableObject } from 'cloudflare:workers'
import { createShell } from '../../src/worker/sandbox/index.ts'
import { DocumentStore } from '../../src/worker/documents.ts'

// Local integration fixture only. Never expose a caller-controlled command route.
const scripts = {
  edit: 'set -e; cat note.md; sed -i "s/draft/revised/g" note.md; cat note.md; mkdir -p nested; echo created > nested/new.md; mv old.md moved.md; rm delete.md',
  read: 'cat note.md; cat /proc/net/dev; pwd; echo shell=${BASH_VERSION:-sh}',
  tools: 'set -e; echo \'{"a":42}\' | jq -r .a; rg --no-config -F draft note.md; sqlite3 :memory: "select 43"; qjs -e "console.log(44)"',
  pdf: 'set -e; echo "= Hello UnDoc" > input.typ; typst compile input.typ "文档.pdf"',
  abort: 'echo incomplete > partial; while :; do :; done',
  timeout: 'echo incomplete > partial; while :; do :; done',
  stdout: 'echo incomplete > partial; while :; do echo 1234567890; done',
  stderr: 'while :; do echo 1234567890 >&2; done',
  symlink: 'ln -s /etc/passwd escape',
  readonly: 'echo bad > /opt/bin/jq',
  binary: 'printf "bad\\000text" > binary',
  failure: 'echo incomplete > partial; exit 7',
  fallback: 'printf "shell=%s" "${BASH_VERSION:-sh}"',
  detached: 'echo existing > /tmp/probe; (while :; do :; done) >/dev/null 2>&1 & echo done',
  concurrent: 'cat note.md; echo second > note.md',
  queued: 'echo should-not-run > bad',
  conflict: 'echo changed > note.md; echo conflict > taken.md',
  pdfConflict: 'set -e; echo changed > note.md; echo "= Rollback" > report.typ; typst compile report.typ report.pdf; echo conflict > taken.md',
}

export class SandboxTest extends DurableObject {
  async fetch(request) {
    const name = new URL(request.url).pathname.slice(1)
    const bucket = this.env.BUCKET
    const space = crypto.randomUUID()
    const shell = createShell(name === 'fallback' ? { get: async () => null } : bucket, space)
    let events = 0
    const docs = new DocumentStore(this.ctx.storage, () => { events++ })
    const batches = []
    const run = crypto.randomUUID()
    const controller = new AbortController()
    const workspace = {
      list: () => docs.list(run),
      read: path => docs.read(path, run),
      stage: (path, content) => docs.stage(run, path, content),
      stageBatch: edits => {
        batches.push([...edits.keys()])
        docs.stageBatch(run, edits)
      },
    }
    let timer
    const keys = []
    try {
      for (const path of ['note.md', 'old.md', 'delete.md']) await docs.save(path, 'official\n', 0)
      await docs.stage(run, 'note.md', 'draft\n')
      if (name === 'conflict' || name === 'pdfConflict') await docs.stage('other', 'taken.md', 'reserved')
      events = 0
      const started = Date.now()
      if (name === 'abort') timer = setTimeout(() => controller.abort(), 450)
      const call = script => shell(script, controller.signal, workspace)
      let result
      if (name === 'concurrent') {
        result = await Promise.all([call('echo first > note.md'), call(scripts.concurrent)])
      } else if (name === 'queued') {
        const waiting = new AbortController()
        const first = call('sleep 1; echo first > note.md')
        const second = shell(scripts.queued, waiting.signal, workspace).catch(error => error.name)
        waiting.abort()
        const cancelled = await second
        const delay = Date.now() - started
        const third = call('cat note.md')
        result = { cancelled, delay, first: await first, third: await third }
      } else {
        result = await call(scripts[name]).catch(error => ({ error: error.name }))
      }
      const elapsed = Date.now() - started
      const changes = await docs.changes(run)
      const official = (await docs.read('note.md')).content
      const assets = []
      for (const asset of (await bucket.list({ prefix: 'spaces/' + space + '/assets/' })).objects) {
        keys.push(asset.key)
        const object = await bucket.get(asset.key)
        const bytes = new Uint8Array(await object.arrayBuffer())
        assets.push({ url: '/api/' + asset.key, name: decodeURIComponent(object.customMetadata.filename),
          type: object.httpMetadata.contentType, magic: new TextDecoder().decode(bytes.subarray(0, 5)), size: bytes.length })
      }
      return Response.json({ result, elapsed, changes, official, assets, events, batches })
    } finally {
      clearTimeout(timer)
      if (keys.length) await bucket.delete(keys)
      await this.ctx.storage.deleteAll()
    }
  }
}
export default {
  fetch(request, env) {
    const name = new URL(request.url).pathname.slice(1)
    if (!Object.hasOwn(scripts, name)) return new Response(null, { status: 404 })
    return env.TEST.get(env.TEST.newUniqueId()).fetch(request)
  },
}
