import kernel from '../../generated/unkernel.wasm'
import { createKernel, MemoryFs } from 'unkernel/web'
import { Toolchain } from '../../src/worker/toolchain.ts'

// Local Wrangler fixture. Read twice on the same mount within the upstream
// metadata TTL, changing both length and content between guest reads.
export default {
  async fetch(request, env) {
    const fs = new MemoryFs({ 'note.md': 'old' })
    const vm = await createKernel({
      kernel, memoryMiB: 64, memoryFallbackMiB: [], cpus: 1, jit: false,
      worker: false, mounts: { '/workspace': fs, '/opt': new Toolchain(env.BUCKET) },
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
      const tools = new URL(request.url).pathname === '/tools'
        ? await shell(`export PATH=/opt/bin:$PATH
          bash --noprofile --norc -c 'echo "$BASH_VERSION"'
          jq --version; rg --version; typst --version
          qjs -e 'console.log(1+2)'; sqlite3 :memory: 'select 2+3;'
          micropython -c 'print(4+5)'; tcc -v 2>&1
          echo 'int f(void){return 8;}' | tcc -c -o /tmp/test.o -
          awk 'BEGIN {print "ok"}' | sed s/ok/ready/; diff /etc/passwd /etc/passwd`)
        : undefined
      const ok = vm.memoryMiB === 64 && !/cache=0x[1-9]|metatimeout=[1-9]/.test(mount)
        && before === 'old' && after === 'updated by host' && fs.readText('/new.md') === 'staged\n'
      return Response.json({ ok, memoryMiB: vm.memoryMiB, mount, before, after, tools }, { status: ok ? 200 : 500 })
    } finally {
      await vm.stop()
    }
  },
}
