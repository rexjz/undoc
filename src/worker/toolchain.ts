import { createHash } from 'node:crypto'
import type { Fs, FsOpenFlags } from 'unkernel/web'
import manifest from './toolchain.json' with { type: 'json' }

type Binary = { size: number; key: string; chunks: string[] }
const files = new Map<string, Binary>(Object.entries(manifest.files))
const block = manifest.block
const maxBlocks = Math.floor(8 * 1024 * 1024 / block)

function fail(code: string): never {
  throw Object.assign(new Error(code), { code })
}

// Keep one instance per SpaceDO. All object names and hashes come from the
// bundled manifest. No guest input is ever concatenated with an R2 key.
export class Toolchain implements Fs {
  private readonly cache = new Map<string, Uint8Array>()
  constructor(private readonly bucket: R2Bucket) {}

  private file(path: string) {
    if (!path.startsWith('/bin/')) fail('ENOENT')
    return files.get(path.slice(5)) ?? fail('ENOENT')
  }

  getattr(path: string) {
    if (path === '/' || path === '/bin') return { type: 'dir' as const, mode: 0o555 }
    return { type: 'file' as const, size: this.file(path).size, mode: 0o555 }
  }

  readdir(path: string) {
    if (path === '/') return [{ name: 'bin', type: 'dir' as const }]
    if (path !== '/bin') fail('ENOTDIR')
    return [...files.keys()].map(name => ({ name, type: 'file' as const }))
  }

  open(path: string, flags: FsOpenFlags) {
    if (flags.write || flags.append || flags.truncate) fail('EROFS')
    const file = this.file(path)
    return { read: async (offset: number, length: number) => {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
          offset < 0 || length < 0 || length > block) fail('EINVAL')
      const result = new Uint8Array(Math.max(0, Math.min(file.size - offset, length)))
      for (let i = 0; i < result.length;) {
        const pos = offset + i
        const data = await this.chunk(file, Math.floor(pos / block))
        const skip = pos % block
        const count = Math.min(data.length - skip, result.length - i)
        result.set(data.subarray(skip, skip + count), i)
        i += count
      }
      return result
    } }
  }

  private async chunk(file: Binary, index: number) {
    const hash = file.chunks[index]
    let bytes = this.cache.get(hash)
    if (!bytes) {
      const offset = index * block
      const length = Math.min(block, file.size - offset)
      const obj = await this.bucket.get(file.key, { range: { offset, length } })
      if (!obj || obj.size !== file.size || !obj.range || !('length' in obj.range)
        || obj.range.length !== length) fail('EIO')
      bytes = new Uint8Array(await obj.arrayBuffer())
      if (bytes.length !== length || createHash('sha256').update(bytes).digest('hex') !== hash) fail('EIO')
    }
    this.cache.delete(hash)
    this.cache.set(hash, bytes)
    if (this.cache.size > maxBlocks) this.cache.delete(this.cache.keys().next().value!)
    return bytes
  }
}
