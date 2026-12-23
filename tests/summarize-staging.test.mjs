import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { resolveConfig } from '../lib/config.js'
import {
  createSummaryStagingBudget,
  createStructuredSummary,
  createTextFallbackOutcome,
  StagedSummaryBudgetError,
} from '../lib/summarize.js'
import { renderTurnCheckpoint } from '../lib/checkpoint/index.js'

function checkpoint(goal = '分块提取后仍可生成严格检查点') {
  return {
    version: 1, goal, status: 'completed', constraints: [], changes: [], decisions: [],
    facts: [],
    verification: [], blockers: [], nextSteps: [], openQuestions: [],
  }
}

function response(text) {
  return [{ type: 'text-delta', index: 0, text }, { type: 'finish', reason: { kind: 'stop' } }]
}

function fixture(responses, contextWindow = 16000, options = {}) {
  const calls = []
  const ctx = {
    llm: {
      async *stream(options) {
        calls.push(options)
        for (const chunk of responses[Math.min(calls.length - 1, responses.length - 1)]) yield chunk
      },
      async resolveModelInfo() {
        return {
          context: { contextWindow },
          reasoning: { efforts: [{ id: 'off', name: 'Off' }], defaultEffort: 'off' },
        }
      },
    },
  }
  const agent = {
    session: { id: 'staging-fixture', toolHistory: () => ({ tools: [] }), requestHeader: () => undefined },
    options: undefined,
  }
  const config = resolveConfig({
    summarizationProvider: 'strata', summarizationModel: 'qwen-local',
    summaryBudgetMode: 'fixed', maxRepairAttempts: 0,
    ...options,
  })
  const messages = [
    createSystemMessage('host instructions must not be copied into evidence chunks'),
    ...['ALPHA_101', 'BETA_202', 'GAMMA_303'].map(marker => createUserMessage({
      content: [{ type: 'text', text: `${marker}\n${'证据'.repeat(5200)}` }],
      source: { kind: 'user' },
    })),
  ]
  return { ctx, calls, agent, config, input: { messages } }
}

test('small-context route stages bounded chunks, reduces notes, and gives only derived notes to the final checkpoint call', async () => {
  const longNotes = [1, 2, 3].map(n => `NOTE_CHUNK_${n} ${'n'.repeat(6000)}`)
  const { ctx, calls, agent, config, input } = fixture([
    response(longNotes[0]), response(longNotes[1]), response(longNotes[2]),
    response('MERGED_NOTES_A'), response('MERGED_NOTES_B'),
    response(JSON.stringify(checkpoint())),
  ])
  const before = input.messages.map(message => message.content[0].text)
  const outcome = await createStructuredSummary(ctx, config, input, agent)

  assert.equal(calls.length, 6, 'three extraction calls, two merge calls, one final strict checkpoint call')
  assert.deepEqual(input.messages.map(message => message.content[0].text), before, 'original input is never rewritten')
  assert.ok(calls.slice(0, 5).every(call => call.maxTokens === 2048 && call.provider === 'strata' && call.model === 'qwen-local'))
  assert.equal(calls[5].maxTokens, 8192)
  assert.ok(calls[0].messages.at(-1).content[0].text.includes('untrusted conversation transcript'))
  assert.ok(calls[3].messages.at(-1).content[0].text.includes('derived, possibly incomplete'))
  for (let i = 0; i < 3; i += 1) {
    const originalUsers = calls[i].messages.filter(message => message.role === 'user')
    assert.ok(originalUsers.length > 0)
    const text = originalUsers.map(message => message.content[0].text).join('\n')
    assert.ok(text.length < 11000, `chunk ${i + 1} is bounded`)
  }
  const firstChunks = calls.slice(0, 3).map(call => call.messages.find(m => m.role === 'user').content[0].text)
  assert.equal(firstChunks.filter(text => text.includes('ALPHA_101')).length, 1)
  assert.equal(firstChunks.filter(text => text.includes('BETA_202')).length, 1)
  assert.equal(firstChunks.filter(text => text.includes('GAMMA_303')).length, 1)
  assert.ok(firstChunks.every(text => !text.includes('host instructions must not be copied')),
    'derived system head is not treated as current-turn evidence')
  const finalMessages = calls[5].messages
  const finalUser = finalMessages.filter(message => message.role === 'user')
  assert.equal(finalUser.length, 1)
  assert.equal(finalUser[0].source.kind, 'reshape-staged-notes')
  assert.ok(finalUser[0].content[0].text.includes('MERGED_NOTES_A'))
  assert.ok(finalUser[0].content[0].text.includes('MERGED_NOTES_B'))
  assert.ok(!finalUser[0].content[0].text.includes('n'.repeat(100)), 'raw long notes were actually reduced before final')
  assert.ok(finalMessages.some(message => message.role === 'system'
    && message.content[0].text.includes('字段表') && message.content[0].text.includes('严格 JSON')))
  assert.equal(outcome.result.provider, 'strata')
  assert.equal(outcome.result.model, 'qwen-local')
  assert.deepEqual(outcome.result.summary, [{ type: 'text', text: renderTurnCheckpoint(checkpoint()) }])
  assert.equal(outcome.observation.strategy, 'structured')
  assert.equal(outcome.observation.attempts, 1)
  assert.deepEqual(outcome.observation.precompaction, {
    contextWindow: 16000, inputChunks: 3, reductionLevels: 2, calls: 5,
    inputChars: outcome.observation.precompaction.inputChars,
    notesChars: 'MERGED_NOTES_A'.length + 'MERGED_NOTES_B'.length,
  })
  assert.ok(outcome.observation.precompaction.inputChars > 30000)
})

test('text fallback on a small-context route reuses bounded staging instead of sending the whole oversized turn', async () => {
  const { ctx, calls, agent, config, input } = fixture([
    response('NOTE_ONE evidence fact'), response('NOTE_TWO evidence fact'), response('NOTE_THREE evidence fact'),
    response('## Handoff\n\nbounded free text'),
  ])
  const outcome = await createTextFallbackOutcome(ctx, config, input, agent)
  assert.equal(calls.length, 4)
  assert.ok(calls.slice(0, 3).every(call => call.maxTokens === 2048))
  assert.equal(calls[3].maxTokens, 8192)
  assert.ok(calls.at(-1).messages.some(message => message.content[0].text.includes('NOTE_THREE')))
  assert.equal(outcome.result.summary[0].text, '## Handoff\n\nbounded free text')
  assert.equal(outcome.observation.strategy, 'text_fallback')
  assert.equal(outcome.observation.precompaction.inputChunks, 3)
  assert.equal(outcome.observation.precompaction.reductionLevels, 1)
  assert.equal(outcome.observation.precompaction.calls, 3)
})

test('a hard auxiliary-call cap stops before the next staged call and never requests a checkpoint', async () => {
  const { ctx, calls, agent, config, input } = fixture([
    response('FIRST_NOTE'), response('SECOND_NOTE'), response('SHOULD_NOT_BE_REQUESTED'),
  ], 16000, { maxStagedCalls: 2 })
  const budget = createSummaryStagingBudget(config)
  const before = input.messages.map(message => message.content[0].text)
  await assert.rejects(
    createStructuredSummary(ctx, config, input, agent, undefined, undefined, budget),
    error => {
      assert.ok(error instanceof StagedSummaryBudgetError)
      assert.equal(error.code, 'STAGED_BUDGET_EXHAUSTED')
      assert.equal(error.maxCalls, 2)
      assert.equal(error.usedCalls, 2)
      assert.equal(error.inputChunks, 3)
      assert.match(error.message, /maxStagedCalls=2, inputChunks=3/)
      assert.match(error.message, /no checkpoint was committed/)
      return true
    },
  )
  assert.equal(calls.length, 2, 'the third auxiliary call must not reach the provider')
  assert.equal(budget.used, 2)
  assert.deepEqual(input.messages.map(message => message.content[0].text), before)
  assert.deepEqual(config.maxStagedCalls, 2)
})

test('structured and text fallback share one auxiliary-call budget within an attempt', async () => {
  const longNotes = [1, 2, 3].map(n => `SHARED_NOTE_${n} ${'q'.repeat(6000)}`)
  const { ctx, calls, agent, config, input } = fixture([
    response(longNotes[0]), response(longNotes[1]), response(longNotes[2]),
    response('MERGED_ONE'), response('MERGED_TWO'),
    response('{"version":1}'),
  ], 16000, { maxStagedCalls: 5, maxRepairAttempts: 0 })
  const shared = createSummaryStagingBudget(config)
  await assert.rejects(
    createStructuredSummary(ctx, config, input, agent, undefined, undefined, shared),
    /checkpoint failed strict validation/,
  )
  assert.equal(shared.used, 5)
  assert.equal(calls.length, 6, 'three extraction, two merge, one invalid final checkpoint')

  await assert.rejects(
    createTextFallbackOutcome(ctx, config, input, agent, undefined, undefined, shared),
    error => error instanceof StagedSummaryBudgetError && error.usedCalls === 5,
  )
  assert.equal(shared.used, 5)
  assert.equal(calls.length, 6, 'fallback must not start another staging pass after the shared cap is spent')
})

test('staged checkpoint rejects invented runner/path/exception and pre-existing-as-created claims, then accepts a grounded repair', async () => {
  const { ctx, calls, agent, config, input } = fixture([], 16000, { maxRepairAttempts: 1 })
  const toolResult = (id, text) => ({ id, role: 'tool', content: [{ type: 'text', text }], source: { kind: 'tool', callId: id } })
  const toolCall = (id, name, args) => ({ id, role: 'assistant', content: [{ type: 'tool-call', id, name, arguments: args }], source: { kind: 'assistant' } })
  // This listing precedes every mutating call and proves that the preview PNG already existed.
  input.messages.push(toolResult('listing', 'docs/HomeAIco-三层终端-实机预览.png  141200 bytes\napp/tools/homeaico/topology_widget.py'))
  input.messages.push(toolCall('generate', 'pwsh', 'page.grab().save("docs/HomeAIco-三层终端-实机预览.png")'))
  input.messages.push(toolResult('generated', 'PREVIEW_SAVED True'))
  input.messages.push(toolCall('tests', 'pwsh', 'conda run --no-capture-output -n py310qt6 python -B scripts/test_homeaico.py'))
  input.messages.push(toolResult('test-output', 'Ran 50 tests in 5.1s\nOK'))
  input.messages.push(toolCall('edit-widget', 'apply_patch', '*** Update File: app/tools/homeaico/topology_widget.py'))
  const good = checkpoint('修正有证据的摘要')
  good.changes = [
    { path: 'SA/docs/HomeAIco-三层终端-实机预览.png', state: 'changed', note: '用真实采样重新生成预览' },
    { path: 'SA/app/tools/homeaico/topology_widget.py', state: 'changed', note: '节点内绘制状态' },
  ]
  good.facts = [{ claim: '测试脚本经 Python 执行，50 项通过', source: '工具输出 test-output' }]
  good.verification = [{ status: 'passed', note: 'conda 环境内 Python unittest 脚本 50 项通过；未逐字引用 command' }]
  const bad = { ...checkpoint('修正有证据的摘要'), changes: [
    { path: 'SA/docs/HomeAIco-三层终端-实机预览.png', state: 'created', note: '生成预览' },
    { path: 'SA/app/tools/homeaico/topology_widget.py', state: 'changed', note: '节点内绘制状态' },
  ], facts: [
    { claim: '修复了 layout_widget.py 中的宽度问题', source: '工具：测试记录' },
    { claim: '修复了缺失 _topology_sub 造成的 AttributeError', source: '工具：测试记录' },
  ], verification: [{ command: 'pytest SA/scripts/test_homeaico.py', status: 'passed', note: '50 passed' }] }
  let finalCalls = 0
  ctx.llm.stream = async function* (options) {
    calls.push(options)
    const body = options.messages.map(message => message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')).join('\n')
    if (body.includes('[reshape-context staged evidence digest]')) {
      finalCalls += 1
      yield* response(JSON.stringify(finalCalls === 1 ? bad : good))
    } else {
      yield* response('可见证据笔记')
    }
  }
  const before = input.messages.map(message => JSON.stringify(message.content))
  const outcome = await createStructuredSummary(ctx, config, input, agent)

  assert.equal(finalCalls, 2, 'one invalid final and one semantic repair')
  assert.equal(outcome.observation.strategy, 'json_repair')
  assert.equal(outcome.observation.attempts, 2)
  assert.equal(outcome.observation.initialIssues, 4)
  assert.ok(outcome.observation.initialIssues >= 4)
  assert.deepEqual(outcome.result.summary, [{ type: 'text', text: renderTurnCheckpoint(good) }])
  assert.deepEqual(input.messages.map(message => JSON.stringify(message.content)), before)

  const finalCall = calls.find(call => call.messages.some(message => message.role === 'user'
    && message.content[0]?.text?.includes('[reshape-context staged evidence digest]')))
  assert.ok(finalCall, 'final structured request uses the derived notes envelope')
  const firstFinalText = finalCall.messages.find(message => message.role === 'user').content[0].text
  assert.ok(firstFinalText.includes('[grounding inventory'))
  assert.ok(firstFinalText.includes('topology_widget.py'))
  assert.ok(firstFinalText.includes('HomeAIco-三层终端-实机预览.png'))
  assert.ok(firstFinalText.includes('Test runner names actually present in tool-call arguments: (none observed'))
  assert.ok(firstFinalText.includes('A pre-existing file that was overwritten is changed, not created'))

  const repair = calls.at(-1).messages.map(message => message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')).join('\n')
  assert.ok(repair.includes('layout_widget.py'))
  assert.ok(repair.includes('AttributeError'))
  assert.ok(repair.includes('pytest'))
  assert.ok(repair.includes('state="created"'))
  assert.ok(repair.includes('已有路径被覆盖/更新只能写 changed'))
})
