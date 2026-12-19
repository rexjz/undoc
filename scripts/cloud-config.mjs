// Generate an ignored config next to wrangler.jsonc so relative paths still
// resolve from the project root. Never put secrets into Worker vars.
import { readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

const target = process.argv[2]
if (!['preview', 'production'].includes(target)) {
  throw new Error('Expected preview or production')
}
const root = new URL('../', import.meta.url)
const local = await readFile(new URL('wrangler.jsonc', root), 'utf8')
const config = JSON.parse(local.replace(/^\s*\/\/.*$/gm, ''))
const db = config.d1_databases.find(d => d.binding === 'DB')
const databases = JSON.parse(execFileSync('pnpm', ['exec', 'wrangler', 'd1', 'list', '--json'], {
  cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
}))
const match = databases.filter(d => d.name === db.database_name)
if (match.length !== 1 || !match[0].uuid) throw new Error('Missing or ambiguous D1 database')
db.database_id = match[0].uuid
config.ai = { binding: 'AI' }
config.vars = { ...config.vars, REQUIRE_INVITATION: 'true', AI_MODEL: process.env.UNDOC_AI_MODEL || '@cf/qwen/qwen3.8-27b' }
config.workers_dev = target === 'preview'
config.preview_urls = false
if (target === 'production') {
  config.routes = [{ pattern: 'undoc.sh', custom_domain: true }]
  // Enforce HTTPS before static files and SPA navigation can bypass the Worker.
  config.assets.run_worker_first = true
}
await writeFile(new URL('wrangler.cloud.json', root), JSON.stringify(config, null, 2) + '\n')
