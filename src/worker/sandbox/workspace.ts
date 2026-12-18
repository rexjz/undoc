import { FsError, type Fs, type FsFile, type FsOpenFlags, type FsSetAttr } from 'unkernel/web'
import type { Shell } from '../agent/tools.ts'
import { encoder, validPath } from '../documents/validation.ts'

export type Workspace = Parameters<Shell>[2]
type Node = {
  ino: number
  type: 'file' | 'dir'
  mode: number
  mtimeMs: number
  source?: string
  data?: Uint8Array
  loading?: Promise<void>
  size: number
  dirty: boolean
}

const MiB = 1024 * 1024
const maxFile = 4 * MiB // includes binary output and temporary files
const maxAllocated = 12 * MiB // count even detached handles and previous buffers
const maxNewEntries = 512
const maxChanges = 256

function fail(code: string): never {
  throw new FsError(code)
}

function validate(path: string) {
  if (path === '/') return
  if (!path.startsWith('/')) fail('EINVAL')
  try { validPath(path.slice(1)) } catch { fail('EINVAL') }
}

const parent = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/'

/** In-memory copy-on-write 9p mount. Names are guest-local absolute paths.
 * There are deliberately no link, device, host path or executable callbacks.
 * Open handles keep pointing at their original inode after rename/unlink. */
export class WorkspaceFs implements Fs {
  private readonly nodes = new Map<string, Node>()
  private readonly originals = new Set<string>()
  private nextInode = 1
  private allocated = 0
  private created = 0
  private limitHit = false
  private readonly workspace: Workspace
  private readonly signal: AbortSignal

  private constructor(workspace: Workspace, signal: AbortSignal) {
    this.workspace = workspace
    this.signal = signal
    this.nodes.set('/', this.node('dir', 0o755))
  }

  static async load(workspace: Workspace, signal: AbortSignal) {
    signal.throwIfAborted()
    const fs = new WorkspaceFs(workspace, signal)
    const entries = await workspace.list()
    signal.throwIfAborted()
    if (entries.length > 12000) fail('ENOSPC')
    for (const { path, type, mtimeMs } of entries) {
      validPath(path)
      const name = '/' + path
      const node = fs.node(type, type === 'dir' ? 0o755 : 0o644)
      node.mtimeMs = mtimeMs
      if (type === 'file') {
        node.source = path
        fs.originals.add(name)
      }
      fs.nodes.set(name, node)
    }
    return fs
  }

  private node(type: Node['type'], mode: number): Node {
    return { type, mode: mode & 0o777, ino: this.nextInode++, size: 0, dirty: false, mtimeMs: Date.now() }
  }

  private get(path: string) {
    this.signal.throwIfAborted()
    validate(path)
    return this.nodes.get(path) ?? fail('ENOENT')
  }

  private reserve(bytes: number) {
    if (this.allocated + bytes > maxAllocated) {
      this.limitHit = true
      fail('ENOSPC')
    }
    this.allocated += bytes
  }

  private async loadBytes(node: Node) {
    if (!node.source || node.data) return
    // 9p may issue concurrent getattr/open requests for the same inode.
    node.loading ??= this.workspace.read(node.source).then(file => {
      this.signal.throwIfAborted()
      if (!file || file.type !== 'file') fail('ESTALE')
      const data = encoder.encode(file.content)
      this.reserve(data.byteLength)
      node.data = data
      node.size = data.length
    })
    await node.loading
  }

  private async attributes(node: Node) {
    await this.loadBytes(node)
    const { ino, type, mode, mtimeMs, size } = node
    return { ino, type, mode, mtimeMs, size, version: 0 }
  }

  getattr(path: string) {
    return this.attributes(this.get(path))
  }

  readdir(path: string) {
    if (this.get(path).type !== 'dir') fail('ENOTDIR')
    const entries = []
    for (const [name, node] of this.nodes) {
      if (name !== '/' && parent(name) === path) {
        entries.push({ name: name.slice(name.lastIndexOf('/') + 1), type: node.type, ino: node.ino })
      }
    }
    return entries
  }

  private resize(node: Node, size: number) {
    this.signal.throwIfAborted()
    if (node.type !== 'file') fail('EISDIR')
    if (!Number.isSafeInteger(size) || size < 0 || size > maxFile) {
      this.limitHit = true
      fail('EFBIG')
    }
    const previous = node.data
    if (!previous || size > previous.length) {
      const capacity = Math.min(maxFile, Math.max(size, (previous?.length ?? 0) * 2))
      this.reserve(capacity)
      node.data = new Uint8Array(capacity)
      if (previous) node.data.set(previous.subarray(0, node.size))
    } else if (size < node.size) {
      previous.fill(0, size, node.size)
    }
    node.size = size
    node.dirty = true
    node.mtimeMs = Date.now()
  }

  private async update(node: Node, attr: FsSetAttr) {
    if (attr.size !== undefined) {
      await this.loadBytes(node)
      this.resize(node, attr.size)
    }
    if (attr.mode !== undefined) node.mode = attr.mode & 0o777
    if (attr.mtimeMs !== undefined) node.mtimeMs = attr.mtimeMs
  }

  setattr(path: string, attr: FsSetAttr) {
    return this.update(this.get(path), attr)
  }

  private handle(node: Node, append: boolean): FsFile {
    return {
      getattr: () => this.attributes(node),
      setattr: attr => this.update(node, attr),
      read: (offset, length) => {
        this.signal.throwIfAborted()
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) fail('EINVAL')
        return node.data!.slice(offset, Math.min(node.size, offset + length))
      },
      write: (offset, bytes) => {
        if (append) offset = node.size
        if (!Number.isSafeInteger(offset) || offset < 0) fail('EINVAL')
        if (!bytes.length) return 0
        this.resize(node, Math.max(node.size, offset + bytes.length))
        node.data!.set(bytes, offset)
        return bytes.length
      },
    }
  }

  async open(path: string, flags: FsOpenFlags) {
    const node = this.get(path)
    if (node.type !== 'file') fail('EISDIR')
    await this.loadBytes(node)
    if (flags.truncate) this.resize(node, 0)
    return this.handle(node, flags.append)
  }

  private add(path: string, type: Node['type'], mode: number) {
    validate(path)
    if (this.nodes.has(path)) fail('EEXIST')
    if (this.get(parent(path)).type !== 'dir') fail('ENOTDIR')
    if (++this.created > maxNewEntries) {
      this.limitHit = true
      fail('ENOSPC')
    }
    const node = this.node(type, mode)
    this.nodes.set(path, node)
    return node
  }

  create(path: string, mode: number) {
    const node = this.add(path, 'file', mode)
    this.resize(node, 0)
    return this.handle(node, false)
  }

  mkdir(path: string, mode: number) {
    this.add(path, 'dir', mode)
  }

  remove(path: string, dir: boolean) {
    const node = this.get(path)
    if (path === '/') fail('EBUSY')
    if (dir !== (node.type === 'dir')) fail(dir ? 'ENOTDIR' : 'EISDIR')
    if (dir && this.readdir(path).length) fail('ENOTEMPTY')
    this.nodes.delete(path)
  }

  rename(from: string, to: string) {
    const node = this.get(from)
    validate(to)
    if (from === '/' || to === '/') fail('EBUSY')
    if (from === to) return
    if (to.startsWith(from + '/')) fail('EINVAL')
    if (this.get(parent(to)).type !== 'dir') fail('ENOTDIR')
    const target = this.nodes.get(to)
    if (target && target.type !== node.type) fail(target.type === 'dir' ? 'EISDIR' : 'ENOTDIR')
    if (target?.type === 'dir' && this.readdir(to).length) fail('ENOTEMPTY')
    const moved = [from]
    if (node.type === 'dir') {
      for (const path of this.nodes.keys()) {
        if (path.startsWith(from + '/')) {
          if (moved.length > maxChanges) fail('ENOSPC')
          validate(to + path.slice(from.length))
          moved.push(path)
        }
      }
    }
    for (const path of moved) {
      this.nodes.set(to + path.slice(from.length), this.nodes.get(path)!)
      this.nodes.delete(path)
    }
  }

  /** Coalesce partial 9p writes at the end of a command. This preserves multi-
   * byte UTF-8 across write boundaries and excludes discarded temporary files.
   * Directories are implicit in DocumentStore.stage(path, content). */
  async changes() {
    if (this.limitHit) throw new Error('Workspace limit exceeded')
    const edits = new Map<string, Uint8Array | null>()
    for (const [path, node] of this.nodes) {
      if (node.type !== 'file' || (!node.dirty && node.source === path.slice(1))) continue
      await this.loadBytes(node)
      edits.set(path.slice(1), node.data!.subarray(0, node.size))
    }
    for (const path of this.originals) {
      if (this.nodes.get(path)?.type !== 'file') edits.set(path.slice(1), null)
    }
    if (edits.size > maxChanges) throw new Error('Too many workspace changes')
    return edits
  }
}
