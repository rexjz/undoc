import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const sources = [
  ['jq', 'jqlang/jq/releases/download/jq-1.8.2/jq-linux-arm64',
    '8b85c817833814ddca00a144c33705546355afccf0cf39b188f3cdb48b852309'],
  ['rg', 'BurntSushi/ripgrep/releases/download/16.0.0/ripgrep-16.0.0-aarch64-unknown-linux-musl.tar.gz',
    '374f1886be881e8e8683d7107278f7af1b6017fda75eb97de71f5783f42b0110', 'ripgrep-16.0.0-aarch64-unknown-linux-musl/rg'],
  ['typst', 'typst/typst/releases/download/v0.15.1/typst-aarch64-unknown-linux-musl.tar.xz',
    '5aa8d74a3d906e60ea12a66ac2f37f8eef1b14cbad7182a745e393a10c23dcee', 'typst-aarch64-unknown-linux-musl/typst'],
]
const mode = process.argv[2]
if (!['prepare', 'local', 'remote'].includes(mode)) throw Error('Expected prepare, local or remote')
const base = resolve('generated/toolchain')
const dest = resolve(base, 'bin')
mkdirSync(dest, { recursive: true })
const digest = data => createHash('sha256').update(data).digest('hex')
for (const [name, source, sha, member] of sources) {
  const archive = resolve(base, name + '.download')
  if (!existsSync(archive)) {
    execFileSync('curl', ['-fsSL', '--retry', '2', '--proto', '=https', 'https://github.com/' + source, '-o', archive])
  }
  if (digest(readFileSync(archive)) !== sha) throw Error('Unexpected release digest for ' + name)
  const bytes = member
    ? execFileSync('tar', ['-xOf', archive, member], { maxBuffer: 128 * 1024 ** 2 })
    : readFileSync(archive)
  writeFileSync(resolve(dest, name), bytes)
}

const block = 512 * 1024
const files = {}
const expected = ['bash', 'jq', 'micropython', 'qjs', 'rg', 'sqlite3', 'tcc', 'typst']
if (readdirSync(dest).sort().join(',') !== expected.join(',')) {
  throw Error('Incomplete or unexpected binary set. Run bash scripts/build-tools.sh first.')
}
for (const name of expected) {
  if (!/^[a-z0-9_-]+$/.test(name)) throw Error('Invalid binary name')
  const path = resolve(dest, name)
  const data = readFileSync(path)
  if (data.readUInt32BE() !== 0x7f454c46 || data.readUInt16LE(18) !== 183) throw Error('Expected aarch64 ELF: ' + name)
  const chunks = []
  for (let offset = 0; offset < data.length; offset += block)
    chunks.push(digest(data.subarray(offset, offset + block)))
  const key = 'shared/toolchain/' + digest(data) + '/' + name
  files[name] = { key, size: data.length, chunks }
  if (mode !== 'prepare') {
    execFileSync('pnpm', ['exec', 'wrangler', 'r2', 'object', 'put', 'undoc-assets/' + key,
      '--file', path, '--' + mode], { stdio: 'inherit' })
  }
}
writeFileSync('src/worker/toolchain.json', JSON.stringify({ block, files }, null, 2) + '\n')
