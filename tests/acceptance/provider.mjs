// Private loopback-only OpenAI-compatible fixture for testing the real Worker
// and SDK approval loop without a production model key or billable requests.
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'

export function fixture(plan) {
  const calls = []
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
        res.writeHead(404).end()
        return
      }
      let raw = ''
      for await (const chunk of req) raw += chunk
      const { messages, tools } = JSON.parse(raw)
      const prompt = messages.findLast(m => m.role === 'user')?.content
      const context = messages.filter(m => m.role === 'system').map(m => m.content).join('\n')
      const runId = context.match(/(?:Server-assigned|服务端分配的) runId ([\w-]+)/)?.[1]
      if (!runId) throw new Error('Expected a server-assigned run ID')
      const turn = calls.filter(c => c.runId === runId)
      const shell = JSON.stringify(prompt).includes('run_bash')
      const [name, args, truncatedSibling] = (plan ? plan.steps(runId) : [
        shell
          ? ['run_bash', { script: 'cd /workspace && printf "草稿" > review.md' }]
          : ['write_file', { path: 'review.md', content: '草稿' }],
        ['commit_staging', { runId, summary: 'Review changes' }],
      ])[turn.length] ?? []
      if (name && !tools?.some(t => t.function.name === name)) throw new Error('Missing tool ' + name)
      calls.push({ runId, name: name || 'summary', ...(plan?.inspect && { context, messages, tools }) })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const id = crypto.randomUUID()
      function write(delta, finish_reason = null) {
        const payload = { id, created: Math.floor(Date.now()/1000), object: 'chat.completion.chunk',
          model: 'test', choices: [{ index: 0, delta, finish_reason }] }
        res.write('data: ' + JSON.stringify(payload) + '\n\n')
      }
      write({ role: 'assistant' })
      if (!name) await plan?.beforeFinish?.()
      await sleep(200)
      if (name) {
        write({ tool_calls: [{ index: 0, id: crypto.randomUUID(), type: 'function',
          function: { name, arguments: JSON.stringify(args) } }] })
        if (truncatedSibling) {
          write({ tool_calls: [{ index: 1, id: crypto.randomUUID(), type: 'function',
            function: { name: 'write_file', arguments: '{"path":"draft.md","content":"unfinished' } }] })
        }
      } else {
        write({ content: 'Review complete.' })
      }
      write({}, truncatedSibling ? 'length' : name ? 'tool_calls' : plan?.finishReason ?? 'stop')
      res.end('data: [DONE]\n\n')
    } catch (error) {
      console.error(error.message)
      res.writeHead(400).end()
    }
  })
  return { server, calls }
}
