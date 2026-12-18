import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelMessage, UIMessage } from 'ai'
import { compactSteps, instructions, recentHistory } from '../src/worker/agent/context.ts'
import { matchesReview, parseFrame, question, route, validSelection, type Approval, type Draft } from '../src/worker/agent/protocol.ts'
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
  assert.match(instructions('draft', [{path:'note.md',after:null}], false), /delete.*note\.md/)
})
