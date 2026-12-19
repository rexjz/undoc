import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ToolRun } from '../src/web/ToolRun.tsx'
import { I18n } from '../src/web/i18n.tsx'
import type { UIMessage } from 'ai'
import { chatBlocks, toolState, toolSummary, type Call } from '../src/web/chatParts.ts'

const assistant = (id: string, ...parts: UIMessage['parts']): UIMessage => ({ id, role: 'assistant', parts })
const read = (toolCallId: string): Call => ({
  toolCallId, type: 'tool-read_file', state: 'output-available', input: { path: toolCallId + '.md' }, output: {},
})
const commit = (output: unknown): Call => ({
  type: 'tool-commit_staging', toolCallId: 'commit', state: 'output-available', input: {}, output,
})

test('streaming tools retain the first key, skip invisible deltas and show the newest call', () => {
  const first = assistant('a', read('one'), {type:'step-start'}, {type:'text', text:' \n'},
    {type:'reasoning', text:'private'}, {type:'data-progress', data:1})
  const initial = chatBlocks([first])[0]
  const second: Call = {type:'dynamic-tool', toolName:'run_bash', toolCallId:'two', state:'input-streaming'}
  for (const call of [second, {...second, state:'input-available', input:{script:'ls'} } as const,
    {...second, state:'output-available', input:{script:'ls'}, output:{exitCode:0}} as const]) {
    const blocks = chatBlocks([first, assistant('b', call)])
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].key, initial.key)
    assert.ok(blocks[0].kind === 'tools')
    assert.deepEqual(blocks[0].calls, [read('one'), call])
  }
})

test('visible text, prompts, approvals and save outcomes interrupt runs on both sides', () => {
  const review: Call = {type:'tool-commit_staging', toolCallId:'ask', state:'approval-requested',
    approval:{id:'approval'}, input:{summary:'Draft', runId:'id'}}
  for (const status of ['applied', 'conflict', 'denied', 'failed']) {
    const blocks = chatBlocks([
      assistant('a', read('1'), {type:'text',text:'Hello'}, read('2'), review, read('3')),
      {role:'user', id:'b', parts:[{type:'text',text:'Next'}]},
      assistant('c', read('4'), commit({scheduled:true}), {type:'data-undoc-apply', data:{status,count:2}}, read('5')),
    ])
    assert.deepEqual(blocks.map(b => b.kind === 'tools' ? b.calls.map(c => c.toolCallId) :
      b.kind === 'apply' ? b.status : b.text), [['1'], 'Hello', ['2'], ['ask'], ['3'], 'Next', ['4', 'commit'], status, ['5']])
  }
  for (const result of [{committed:true}, {committed:false,error:'conflict'}]) {
    assert.equal(chatBlocks([assistant('a', read('1'), commit(result), read('2'))]).length, 3)
  }
})

test('tool status includes failed commands, application errors, rejection and preliminary results', () => {
  const base = {type:'tool-run_bash', toolCallId:'bash', input:{script:' echo  hi\n' + 'x'.repeat(500)}} as const
  const call = {...base, state:'output-available', output:{exitCode:1}} as const
  assert.equal(toolState(call), 'output-error')
  assert.equal(toolState({...call, preliminary:true}), 'input-available')
  assert.equal(toolState({...call, output:{exitCode:0}}), 'output-available')
  assert.equal(toolState(commit({error:'conflict'})), 'output-error')
  assert.equal(toolState({...base, state:'output-error', errorText:'bad'}), 'output-error')
  assert.equal(toolState({...base, state:'approval-responded', approval:{id:'id',approved:false}}), 'output-denied')
  assert.match(toolSummary(call), /^echo hi x+$/)
  assert.ok(toolSummary(call).length <= 160)
  assert.equal(toolSummary(read('doc')), 'doc.md')
})

test('collapsed tools render only the latest summary and flag earlier issues without formatting payloads', () => {
  const first: Call = { type: 'tool-read_file', toolCallId: 'old', input: { path: 'old.md' },
    state: 'output-error', errorText: 'hidden failure details' }
  const latest: Call = {
    type: 'tool-read_file', state: 'output-available', toolCallId: 'latest', input: { path: 'brief.md' },
    output: { toJSON() { throw new Error('Large tool payload was serialized while closed') } },
  }
  const html = renderToStaticMarkup(createElement(I18n, {
    children: createElement(ToolRun, { calls: [first, latest], reveal() {} }),
  }))
  assert.equal(html.match(/<button /g)?.length, 1)
  assert.match(html, /aria-expanded="false"/)
  assert.match(html, /2 tool calls/)
  assert.match(html, /Earlier call failed/)
  assert.match(html, /Read document/)
  assert.match(html, /brief\.md/)
  assert.match(html, /Done/)
  assert.doesNotMatch(html, /<pre|hidden failure details|old\.md/)
})
