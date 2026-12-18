// Rebuild from the pinned npm distribution. Never commit or serve the guest
// image as a static asset: Wrangler imports it as a precompiled Wasm module.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const source = await readFile(new URL(import.meta.resolve('unkernel/unkernel.wasm')))
const digest = createHash('sha256').update(source).digest('hex')
if (digest !== '462be42ae29e3b0797dbb49fd55bf1a092d8b7f31c4dcd781c42038edd52d61b') {
  throw new Error('Unknown unkernel build. Review guest/src/kw9p.c and the Wasm sections before upgrading.')
}

// The bundled guest kw9p fixes the mount options in a C string. Shorten
// it in place with NUL padding, preserving ELF offsets and cpio file sizes.
const oldOptions = Buffer.from('cache=readahead,metatimeout=1000,noxattr,access=client,msize=131072')
const newOptions = Buffer.from('cache=none,metatimeout=0,noxattr,access=client,msize=131072')
const start = source.indexOf(oldOptions)
if (start < 0 || source.lastIndexOf(oldOptions) !== start || source[start + oldOptions.length] !== 0)
  throw new Error('Unexpected kw9p options')
source.fill(0, start, start + oldOptions.length)
newOptions.copy(source, start)

// Only ship the UP kernel and base initramfs. No SMP delta, disk template
// or debug names. Read unsigned LEB128 lengths from the verified input.
let offset = 8
function length() {
  let value = 0
  for (let shift = 0; shift < 35; shift += 7) {
    const byte = source.readUInt8(offset++)
    value += (byte & 127) * 2 ** shift
    if (!(byte & 128)) return value
  }
  throw new Error('Invalid Wasm section length')
}
const omit = new Set(['unkernel.kernel.smp.kwpatch', 'unkernel.datadisk', 'name'])
const sections = [source.subarray(0, offset)]
while (offset < source.length) {
  const from = offset
  const type = source[offset++]
  const size = length()
  const end = offset + size
  if (type === 0) {
    const n = length()
    const name = source.toString('utf8', offset, offset + n)
    if (omit.delete(name)) {
      offset = end
      continue
    }
  }
  sections.push(source.subarray(from, end))
  offset = end
}
const output = Buffer.concat(sections)
if (omit.size || !WebAssembly.validate(output)) throw new Error('Unexpected kernel sections or invalid image')
const directory = new URL('../generated/', import.meta.url)
await mkdir(directory, { recursive: true })
await writeFile(new URL('unkernel.wasm', directory), output)
console.log('Prepared single-core kernel with uncached 9p (%d bytes)', output.length)
