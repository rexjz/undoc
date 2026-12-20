import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelMessage, UIMessage, UIMessageChunk } from 'ai'
import { applyAtFinish, requiresApproval, settleTruncatedTools } from '../src/worker/agent/apply.ts'
import { DocumentError } from '../src/worker/documents/validation.ts'
import { compactSteps, instructions, recentHistory, stepMessages } from '../src/worker/agent/context.ts'
import { matchesReview, parseFrame, parseSubmission, route, validSelection, type Approval, type Draft } from '../src/worker/agent/protocol.ts'
import { workspaceTools } from '../src/worker/agent/tools.ts'

const user = { id: 'q', role: 'user', parts: [{type: 'text', text: 'Organize notes'}] } satisfies UIMessage
const input = { runId: 'draft', summary: 'Update notes' }
const review = { summary: input.summary, toolCallId: 'call' }
const draft = { runId: input.runId, questionId: user.id, requestId: 'req' }
const decision: Approval = {type: 'cf_agent_tool_approval', toolCallId: 'call', approvalId: 'approval', approved: true}
const pending: UIMessage = {id: 'a', role: 'assistant', parts: [{
  type: 'tool-commit_staging', toolCallId: review.toolCallId, input,
  state: 'approval-requested', approval: {id: 'approval'},
}]}

test('admission forwards only new text, stripping injected history, metadata, control frames and client tools', () => {
  const question = (body: string) => parseSubmission(body)?.message
  const submit = (last: unknown) => JSON.stringify({trigger: 'submit-message', clientTools: [{}],
    messages: [{role: 'system', parts: []}, pending, last]})
  assert.deepEqual(question(submit({...user, metadata: {system: 'untrusted'}})), user)
  assert.equal(question(submit(pending)), undefined)
  assert.equal(question(submit({...user, parts: [...user.parts, ...pending.parts]})), undefined)
  assert.equal(question(submit({...user, parts: [{type: 'text', text: ' '.repeat(20000)}]})), undefined)
  for (const type of ['cf_agent_chat_messages', 'cf_agent_chat_clear', 'cf_agent_state',
    'cf_agent_tool_result', 'rpc', 'cf_agent_tool_approval']) {
    assert.equal(parseFrame(JSON.stringify({type, messages: [pending]})), undefined)
  }
  assert.equal(parseFrame(JSON.stringify({...decision, approved: 'true'})), undefined)
  assert.deepEqual(parseFrame(JSON.stringify({...decision, input, autoContinue: false})), decision)
})

test('viewer routing fails closed before SDK upgrade, subagent or get-messages suffix handling', () => {
  function request(path: string, role = 'viewer', method = 'GET', upgrade = false) {
    return new Request('https://undoc.test' + path, {method, headers: {
      'x-undoc-role': role, 'x-undoc-space': 'a', 'x-undoc-user': 'u',
      ...(upgrade && { upgrade: 'websocket' }),
    }})
  }
  assert.equal(route(request('/api/spaces/a/docs/tree')), 'documents')
  assert.equal(route(request('/api/spaces/a/docs/ws?_pk=undoc:chat', 'viewer', 'GET', true)), 'documents')
  for (const path of ['/api/spaces/a/docs/changes', '/api/spaces/b/docs/tree', '/api/spaces/a/docs/get-messages',
    '/api/spaces/a/docs/sub/get-messages', '/agents/space-do/a/sessions', '/agents/space-do/a/get-messages']) {
    assert.equal(route(request(path)), undefined)
    assert.equal(route(request(path, 'viewer', 'GET', true)), undefined)
  }
  assert.equal(route(request('/api/spaces/a/docs/file', 'viewer', 'PUT')), undefined)
  assert.equal(route(request('/agents/space-do/a', 'viewer', 'GET', true)), undefined)
  assert.equal(route(request('/agents/space-do/a', 'editor', 'GET', true)), 'chat')
  assert.equal(route(request('/agents/space-do/a/_sub/agent/foo', 'owner', 'GET', true)), undefined)
})

test('approval requires matching persisted assistant, state, run, summary and both identifiers', () => {
  const record = {...draft, review}
  assert.ok(matchesReview(pending, record, decision, 'approval-requested'))
  assert.ok(!matchesReview(pending, record, decision, 'approval-responded'))
  assert.ok(!matchesReview(user, record, decision, 'approval-requested'))
  assert.ok(!matchesReview(pending, {...draft}, decision, 'approval-requested'))
  assert.ok(!matchesReview(pending, {...record, runId: 'other'}, decision, 'approval-requested'))
  assert.ok(!matchesReview(pending, {...record, review: {...review, summary: 'different'}}, decision, 'approval-requested'))
  for (const changed of [{toolCallId: 'other'}, {approvalId: 'other'}]) {
    assert.ok(!matchesReview(pending, record, {...decision, ...changed}, 'approval-requested'))
  }
  const changes = [{path:'a.md'}, {path:'b.md'}]
  assert.ok(validSelection({...decision, paths: ['a.md']}, changes))
  for (const paths of [[], ['c.md'], ['a.md', 'a.md']]) assert.ok(!validSelection({...decision, paths}, changes))
  assert.ok(!validSelection({...decision, approved: false, paths: ['a.md']}, changes))
})

test('tool policy freezes once, blocks later writes, enforces server decision and limits partial commit to approved paths', async () => {
  const calls: unknown[] = []
  const docs = {
    list: async () => [], read: async () => null, search: async () => [],
    stage: async () => { assert.fail('draft must stay immutable') },
    stageBatch: () => { assert.fail('draft must stay immutable') },
    changes: async () => calls.length < 2 ? [{...input, path:'a.md', baseVersion:0, before:null, after:'abc'}] : [],
    freeze: async (run: string) => { calls.push(run) },
    reject: async () => { assert.fail('already closed') },
    commit: async (run: string, summary: string, paths?: string[]) => {
      calls.push({run, summary, paths})
      return {id:'c', paths: paths!}
    },
  }
  const signal = new AbortController().signal
  const record: Draft = {...draft}
  const { tools, requireReview } = workspaceTools(docs, record, () => {}, false, signal,
    async (_, __, workspace) => {
      workspace.stageBatch(new Map([['a.md', 'change']]))
      return { exitCode: 0, stdout: '', stderr: '' }
    })
  const options = {toolCallId: 'call', messages: [], abortSignal: signal, context: {}}
  assert.notEqual(await requireReview({...input, runId:'other'}, options), 'user-approval')
  assert.equal(await requireReview(input, options), 'user-approval')
  assert.notEqual(await requireReview(input, {...options, toolCallId:'replay'}), 'user-approval')
  await assert.rejects(Promise.resolve(tools.write_file.execute!({path:'a.md',content:'change'}, options)), /review/i)
  await assert.rejects(Promise.resolve(tools.run_bash!.execute!({ script: 'test' }, options)), /review/i)
  await tools.commit_staging.execute!(input, options)
  assert.deepEqual(calls, ['draft'])
  record.review!.decision = {...decision, paths:['a.md']}
  const resumed = workspaceTools(docs, structuredClone(record), () => {}, true, signal)
  assert.equal(await resumed.requireReview(input, options), 'user-approval')
  await resumed.tools.commit_staging.execute!({...input, runId:'other'}, options)
  await resumed.tools.commit_staging.execute!(input, options)
  await resumed.tools.commit_staging.execute!(input, options)
  assert.deepEqual(calls, ['draft', {run:'draft', summary:input.summary, paths:['a.md']}])
})

function automaticRun() {
  const run: Draft = {...draft, auto: {actor: {user:'editor', session:'session', space:'space'}}}
  const calls: string[] = []
  const abort = new AbortController()
  const docs = {
    list: async () => [], read: async () => null, search: async () => [],
    stage: async () => {}, stageBatch: () => {},
    changes: async () => [{...input, path:'a.md', baseVersion:0, before:null, after:'abc'}],
    freeze: async (id: string) => { calls.push('freeze ' + id) },
    reject: async (id: string) => { calls.push('reject ' + id) },
    commit: async (id: string, summary: string) => {
      calls.push('commit ' + id + ' ' + summary)
      return {id:'c', paths:['a.md']}
    },
  }
  const finish = async (chunks: UIMessageChunk[], access = async () => true) => {
    const output: UIMessageChunk[] = []
    const source = new ReadableStream<UIMessageChunk>({start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    }})
    await source.pipeThrough(applyAtFinish(docs, run, abort.signal, access, () => {}))
      .pipeTo(new WritableStream({write(chunk) { output.push(chunk) }}))
    return output
  }
  return {docs, calls, run, abort, finish}
}

const stop = {type:'finish', finishReason:'stop'} as const

test('a length stop fails only unanswered server calls and preserves reviews and completed results', async () => {
  const call = (toolCallId: string) => ({
    type: 'tool-input-available', toolName: 'write_file', toolCallId, input: {},
  } as const)
  const chunks: UIMessageChunk[] = [
    call('done'), {type:'tool-output-available', toolCallId:'done', output:{staged:true}},
    call('failed'), {type:'tool-output-error', toolCallId:'failed', errorText:'failed'},
    {...call('review'), toolName:'commit_staging'},
    {type:'tool-approval-request', toolCallId:'review', approvalId:'approval'},
    call('skipped'),
  ]
  const finish = {type:'finish', finishReason:'length'} as const
  const output: UIMessageChunk[] = []
  await new ReadableStream<UIMessageChunk>({start(controller) {
    for (const chunk of [...chunks, finish]) controller.enqueue(chunk)
    controller.close()
  }}).pipeThrough(settleTruncatedTools('zh-CN')).pipeTo(new WritableStream({write(chunk) { output.push(chunk) }}))
  assert.deepEqual(output, [...chunks, {
    type:'tool-output-error', toolCallId:'skipped', errorText:'模型输出达到长度限制，未执行此操作。',
  }, finish])
})

test('automatic is the default for new runs only, with an explicit manual opt-in', () => {
  assert.equal(requiresApproval(), false)
  assert.equal(requiresApproval('false'), false)
  assert.equal(requiresApproval('true'), true)
  assert.equal(requiresApproval('typo'), true)
  const {docs, run, abort} = automaticRun()
  for (const unsafe of [draft, {...run, review}, {...run, runId:'mcp-external'}]) {
    assert.throws(() => applyAtFinish(docs, unsafe, abort.signal, async () => true, () => {}))
  }
})

test('commit_staging only records a summary and locks further writes until clean finish', async () => {
  const {docs, run, calls, abort, finish} = automaticRun()
  const {tools, requireReview} = workspaceTools(docs, run, () => {}, false, abort.signal)
  const options = {toolCallId:'call', messages:[], abortSignal:abort.signal, context:{}}
  assert.equal(await requireReview(input, options), undefined)
  await tools.commit_staging.execute!({...input, runId:'mcp-other'}, options)
  assert.equal(run.auto?.summary, undefined)
  assert.deepEqual(await tools.commit_staging.execute!(input, options), {scheduled:true, runId:run.runId})
  await assert.rejects(Promise.resolve(tools.delete_file.execute!({path:'a.md'}, options)), /finalized/)
  assert.deepEqual(calls, [])
  assert.deepEqual(await finish([stop]), [{type:'data-undoc-apply', data:{status:'applied', count:1}}, stop])
  assert.deepEqual(calls, ['freeze draft', 'commit draft Update notes'])
})

test('normal completion supplies a default summary, conflicts discard the entire draft', async () => {
  const success = automaticRun()
  await success.finish([stop])
  assert.deepEqual(success.calls, ['freeze draft', 'commit draft AI · a.md'])
  const conflict = automaticRun()
  conflict.docs.commit = async () => { throw new DocumentError(409, 'Version changed') }
  assert.deepEqual(await conflict.finish([stop]), [{type:'data-undoc-apply', data:{status:'conflict', count:1}}, stop])
  assert.deepEqual(conflict.calls, ['freeze draft', 'reject draft'])
})

test('failed, partial, aborted and unauthorized turns cannot publish', async () => {
  const streams: UIMessageChunk[][] = [
    [], [{type:'abort'}, stop], [{type:'error', errorText:'failed'}, stop],
    [{type:'finish', finishReason:'tool-calls'}], [{type:'finish', finishReason:'length'}],
    [{type:'tool-output-available', toolCallId:'cmd', output:{exitCode:1}}, stop],
    [{type:'tool-output-error', toolCallId:'edit', errorText:'failed'}, stop],
  ]
  for (const chunks of streams) {
    const attempt = automaticRun()
    await attempt.finish(chunks)
    assert.ok(!attempt.calls.some(action => action.startsWith('commit')))
  }
  for (const cancel of [true, false]) {
    const attempt = automaticRun()
    await attempt.finish([stop], async () => {
      if (cancel) attempt.abort.abort()
      return cancel
    })
    assert.deepEqual(attempt.calls, ['freeze draft', 'reject draft'])
  }
})

test('compaction preserves original UI data, the current goal and recent tool pairs', () => {
  const messages: ModelMessage[] = []
  for (let i = 0; i < 4; i++) {
    const call = {toolCallId: 'call'+i, toolName: 'read_file'}
    messages.push({role:'assistant',content:[{type:'tool-call', ...call, input:{path:i+'.md'}}]},
      {role:'tool',content:[{type:'tool-result',...call,output:{type:'text',value:'body'.repeat(2000)}}]})
  }
  const snapshot = structuredClone(messages)
  const compacted = compactSteps(messages)
  assert.deepEqual(snapshot, messages)
  assert.deepEqual(compacted.slice(-4), messages.slice(-4))
  assert.ok(JSON.stringify(compacted[1]).length < 600)
  assert.match(JSON.stringify(compacted[1]), /0\.md/)
  const old = Array.from({length:8}, (_,i) => ({...user,id:'old'+i}))
  const window = recentHistory([...old,user,pending])
  assert.ok(window.summary.includes('Organize notes'))
  assert.deepEqual(window.recent.slice(-2), [user,pending])
  const changes = [{path:'note.md',after:null}]
  assert.doesNotMatch(instructions('draft', changes, false), /note\.md/)
  assert.match(String(stepMessages('legacy')([], changes)[0].content), /delete.*note\.md/)
})
