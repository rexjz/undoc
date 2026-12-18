import kernel from '../../../generated/unkernel.wasm'
import { createKernel, type KernelHandle } from 'unkernel/web'
import type { Shell } from '../agent/tools.ts'
import { Toolchain } from '../toolchain.ts'
import { publish } from './publish.ts'
import { WorkspaceFs, type Workspace } from './workspace.ts'

const deadlineMs = 15_000
const outputBytes = 8000
const decoder = new TextDecoder()
const encoder = new TextEncoder()

// Pass the script as one argv value. A manifest entry alone does not guarantee
// the local R2 object exists, so probe the guest binary before choosing bash.
const launch = [
  'if command -v bash >/dev/null && bash --noprofile --norc -c : 2>/dev/null; then',
  '  exec bash --noprofile --norc -c "$1"',
  'fi',
  'exec /bin/sh -c "$1"',
].join('\n')

function bounded(value: string) {
  const bytes = new Uint8Array(outputBytes)
  const { written } = encoder.encodeInto(value, bytes)
  return decoder.decode(bytes.subarray(0, written))
}

class Pipe {
  private readonly data = new Uint8Array(outputBytes)
  private used = 0

  async consume(stream: ReadableStream<Uint8Array>, overflow: () => void) {
    const reader = stream.getReader()
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        const size = Math.min(value.length, this.data.length - this.used)
        this.data.set(value.subarray(0, size), this.used)
        this.used += size
        if (size < value.length) {
          overflow()
          return
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  text() { return decoder.decode(this.data.subarray(0, this.used)) }
}

/** One factory per SpaceDO. Only the verified /opt cache and the queue survive
 * a call. Each command has a new kernel, a new workspace and no network device. */
export function createShell(bucket: R2Bucket, spaceId: string): Shell {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(spaceId)) throw new Error('Invalid sandbox space')
  const tools = new Toolchain(bucket)
  let tail = Promise.resolve()

  async function execute(script: string, signal: AbortSignal, workspace: Workspace, previous: Promise<void>) {
    signal.throwIfAborted()
    if (script.length > 16000 || script.includes('\0')) throw new Error('Invalid shell script')
    const controller = new AbortController()
    const stdout = new Pipe()
    const stderr = new Pipe()
    let vm: KernelHandle | undefined
    let stopping: ReturnType<KernelHandle['stop']> | undefined
    let failure: { code: number; message: string } | undefined
    let cancel!: () => void
    const interrupted = new Promise<never>((_, reject) => { cancel = () => reject(controller.signal.reason) })
    const stop = () => {
      if (vm) stopping ??= vm.stop()
      return stopping
    }
    const interrupt = (code: number, message: string) => {
      failure ??= { code, message }
      controller.abort()
      void stop()
      cancel()
    }
    const onAbort = () => interrupt(130, 'Sandbox cancelled')
    const timer = setTimeout(() => interrupt(124, 'Sandbox timed out'), deadlineMs)
    signal.addEventListener('abort', onAbort, { once: true })
    const abort = controller.signal
    let exitCode = 1
    let urls: string[] = []
    try {
      // Include time waiting for the previous guest. Storage calls cannot be
      // cancelled, so gate their continuations with the same signal.
      await Promise.race([previous, interrupted])
      const fs = await Promise.race([WorkspaceFs.load(workspace, abort), interrupted])
      try {
        vm = await createKernel({
          kernel, memoryMiB: 64, memoryFallbackMiB: [], cpus: 1, jit: false, worker: false,
          signal: abort, log: () => {},
          mounts: {
            '/workspace': { fs, timeout: deadlineMs, requestTimeout: 0 },
            '/opt': { fs: tools, readOnly: true, timeout: deadlineMs, requestTimeout: 0 },
          },
        })
        abort.throwIfAborted()
        const proc = await vm.spawn('/bin/sh', ['-c', launch, 'undoc', script], {
          pty: false, cwd: '/workspace', env: { PATH: '/opt/bin:/bin:/usr/bin' },
          signal: abort, timeout: deadlineMs,
        })
        // Drain both pipes concurrently. On overflow, stop the whole machine,
        // including any descendants still holding the other pipe open.
        const [end] = await Promise.all([
          proc.ended,
          stdout.consume(proc.stdout, () => interrupt(125, 'Sandbox stdout limit exceeded')),
          stderr.consume(proc.stderr, () => interrupt(125, 'Sandbox stderr limit exceeded')),
          proc.stdin.close().catch(() => {}),
        ])
        abort.throwIfAborted()
        if (end.type === 'exit') exitCode = end.code
        else if (end.type === 'signal') exitCode = 128 + end.signal
        else throw new Error('Guest disconnected')
      } finally {
        await stop()
      }
      abort.throwIfAborted()
      // Only a completed command can publish. Unlinked temporaries and partial
      // files from a cancelled, failed or timed-out program stay in the VM.
      if (exitCode === 0) urls = await Promise.race([
        publish(fs, workspace, bucket, spaceId, abort), interrupted,
      ])
    } catch {
      signal.throwIfAborted()
      failure ??= { code: 126, message: 'Sandbox failed to run or stage output. Check paths, sizes and file types.' }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    signal.throwIfAborted()
    return {
      exitCode: failure?.code ?? exitCode,
      stdout: bounded([...urls, stdout.text()].join('\n')),
      stderr: bounded((failure ? failure.message + '\n' : '') + stderr.text()),
    }
  }

  return (script, signal, workspace) => {
    const result = execute(script, signal, workspace, tail)
    // A waiter can be cancelled before its predecessor exits. Keep the
    // predecessor in the chain so the next call still waits for teardown.
    tail = Promise.allSettled([tail, result]).then(() => {})
    return result
  }
}
