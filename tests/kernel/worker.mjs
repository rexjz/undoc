import kernel from '../../generated/unkernel.wasm'
import { createKernel, MemoryFs } from 'unkernel/web'

// Local Wrangler fixture. Read twice on the same mount within the upstream
// metadata TTL, changing both length and content between guest reads.
export default {
  async fetch() {
    const fs = new MemoryFs({ 'note.md': 'old' })
    const vm = await createKernel({
      kernel, memoryMiB: 64, memoryFallbackMiB: [], cpus: 1, jit: false,
      worker: false, mounts: { '/workspace': fs },
    })
    try {
      async function shell(command) {
        const result = await vm.exec('sh', ['-ec', command])
        if (result.exitCode !== 0) throw new Error(result.stderr)
        return result.stdout
      }
      const mount = await shell('grep " /workspace 9p " /proc/mounts')
      const before = await shell('cat /workspace/note.md')
      fs.writeFile('/note.md', 'updated by host')
      const after = await shell('cat /workspace/note.md')
      await shell('echo staged > /workspace/new.md')
      const ok = vm.memoryMiB === 64 && !/cache=0x[1-9]|metatimeout=[1-9]/.test(mount)
        && before === 'old' && after === 'updated by host' && fs.readText('/new.md') === 'staged\n'
      return Response.json({ ok, memoryMiB: vm.memoryMiB, mount, before, after }, { status: ok ? 200 : 500 })
    } finally {
      await vm.stop()
    }
  },
}
