import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  createAssistantMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'

import { resolveConfig } from '../lib/config.js'
import {
  createStructuredSummary,
  createTextFallbackSummary,
  createTextFallbackOutcome,
  CheckpointInvalidError,
  SummaryFallbackError,
  estimateSummarySourceTokens,
} from '../lib/summarize.js'
import { CHECKPOINT_PROMPT, renderTurnCheckpoint } from '../lib/checkpoint/index.js'
import { buildPromptCatalog } from '../lib/prompt-admin.js'
import { COMPACTION_INSTRUCTION } from '../lib/vendor/dsh-compaction-basic/summarizer.js'

function checkpoint(goal = '本轮目标') {
  return {
    version: 1,
    goal,
    status: 'completed',
    constraints: [],
    changes: [],
    decisions: [],
    facts: [],
    verification: [],
    blockers: [],
    nextSteps: [],
    openQuestions: [],
  }
}

function response(text) {
  return [
    { type: 'text-delta', index: 0, text },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function harness(responses, configInput = {}) {
  const calls = []
  const ctx = {
    llm: {
      async *stream(options) {
        calls.push(options)
        const entry = responses[Math.min(calls.length - 1, responses.length - 1)]
        if (entry instanceof Error) throw entry
        for (const chunk of entry) yield chunk
      },
    },
  }
  const session = {
    id: 'fake-session',
    toolHistory: () => ({ tools: [] }),
    requestHeader: () => undefined,
  }
  const agent = { session, options: undefined }
  const config = resolveConfig({
    summarizationProvider: 'explicit-provider',
    summarizationModel: 'explicit-model',
    summaryBudgetMode: 'fixed',
    ...configInput,
  })
  const input = { messages: [createSystemMessage('system'), createUserMessage({
    content: [{ type: 'text', text: '请总结本轮。' }],
    source: { kind: 'user' },
  })] }
  return { ctx, calls, agent, config, input }
}

test('createStructuredSummary: valid JSON produces one rendered text summary with system-role instructions for an explicit custom route', async () => {
  const value = checkpoint('实现并验证当前轮摘要')
  const { ctx, calls, agent, config, input } = harness([response(JSON.stringify(value))])
  const outcome = await createStructuredSummary(ctx, config, input, agent)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].provider, 'explicit-provider')
  assert.equal(calls[0].model, 'explicit-model')
  assert.equal(calls[0].purpose, 'compaction')
  assert.equal(calls[0].maxTokens, 8192)
  assert.equal(calls[0].reasoningEffort, undefined)
  assert.equal(calls[0].toolHistory.tools.length, 0)
  assert.equal(calls[0].messages.length, 3)
  assert.equal(calls[0].messages[2].role, 'system')
  assert.ok(calls[0].messages[2].content[0].text.length > 100)
  assert.deepEqual(calls[0].messages.slice(0, -1), input.messages,
    '真实会话前缀必须原样保留；生成器指令不能冒充最后一条用户消息')
  assert.equal(calls[0].messages.at(-1).source.kind, 'system-prompt')
  assert.deepEqual(outcome.result.summary, [
    { type: 'text', text: renderTurnCheckpoint(value) },
  ])
  assert.equal(outcome.result.provider, 'explicit-provider')
  assert.equal(outcome.result.model, 'explicit-model')
  assert.equal(outcome.result.llmStreamCall, true)
  assert.equal(outcome.result.rawOutput[0].type, 'text')
  assert.equal(outcome.result.rawOutput[0].text, JSON.stringify(value))
  assert.equal(outcome.result.maxTokens, 8192)
  const { budget, ...observation } = outcome.observation
  assert.deepEqual(observation, {
    strategy: 'structured',
    attempts: 1,
    initialIssues: 0,
    finalIssues: 0,
    rawOutputChars: JSON.stringify(value).length,
  })
  assert.equal(budget.budgetMode, 'fixed')
  assert.equal(budget.compressionLevel, 'balanced')
  assert.equal(budget.configuredMaxOutputTokens, 8192)
  assert.equal(budget.effectiveMaxOutputTokens, 8192)
  assert.ok(budget.sourceTokens > 0)
  assert.ok(budget.targetTokens > 0)
})

test('native cloud calls put the checkpoint/repair instruction in a request-only user input after the untouched region', async () => {
  const bad = '{"version":1,"goal":'
  const good = JSON.stringify(checkpoint('DeepSeek Messages 的顺序约束'))
  const { ctx, calls, agent, config, input } = harness([response(bad), response(good)], {
    summarizationProvider: 'deepseek-official',
    summarizationModel: 'deepseek-flash',
  })
  const outcome = await createStructuredSummary(ctx, config, input, agent)
  assert.equal(outcome.observation.strategy, 'json_repair')
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.provider, 'deepseek-official')
    assert.equal(call.messages.length, 3)
    assert.deepEqual(call.messages.slice(0, -1), input.messages,
      'the trailing user prompt must not replace or reorder the real conversation prefix')
    const instruction = call.messages.at(-1)
    assert.equal(instruction.role, 'user',
      'DeepSeek Messages rejects a trailing system update when the region ends with an assistant reply')
    assert.equal('source' in instruction, false, 'request-only user input must not impersonate a durable user turn')
    assert.equal('id' in instruction, false)
    assert.ok(instruction.content[0].text.length > 100)
  }
  assert.ok(calls[1].messages.at(-1).content[0].text.includes(bad))
  assert.ok(calls[1].messages.at(-1).content[0].text.includes('JSON'))
})

test('the text fallback shares the native-cloud request-only user instruction envelope', async () => {
  const { ctx, calls, agent, config, input } = harness([response('## handoff\n\nplain text fallback')], {
    summarizationProvider: 'deepseek-account',
    summarizationModel: 'deepseek-v4-flash',
  })
  const outcome = await createTextFallbackOutcome(ctx, config, input, agent)
  assert.equal(outcome.observation.strategy, 'text_fallback')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].provider, 'deepseek-account')
  assert.equal(calls[0].messages.length, 3)
  assert.deepEqual(calls[0].messages.slice(0, -1), input.messages)
  assert.equal(calls[0].messages.at(-1).role, 'user')
  assert.equal('source' in calls[0].messages.at(-1), false)
  assert.ok(calls[0].messages.at(-1).content[0].text.includes('handoff editor'))
  assert.equal(outcome.result.provider, 'deepseek-account')
})

test('createStructuredSummary: one repair call is made after invalid JSON', async () => {
  const bad = '{"version":1,"goal":'
  const good = JSON.stringify(checkpoint('修复后通过'))
  const { ctx, calls, agent, config, input } = harness([response(bad), response(good)])
  const outcome = await createStructuredSummary(ctx, config, input, agent)

  assert.equal(calls.length, 2)
  assert.equal(calls[1].messages.at(-1).role, 'system',
    '修复提示也不能成为新的用户任务')
  assert.ok(calls[1].messages.at(-1).content[0].text.includes(bad))
  assert.ok(calls[1].messages.at(-1).content[0].text.includes('JSON'))
  assert.equal(outcome.observation.strategy, 'json_repair')
  assert.equal(outcome.observation.attempts, 2)
  assert.ok(outcome.observation.initialIssues > 0)
  assert.equal(outcome.observation.finalIssues, 0)
  assert.equal(outcome.observation.rawOutputChars, good.length)
})

test('summary calls use the lowest advertised reasoning effort for initial, repair and fallback', async () => {
  const { ctx, calls, agent, config, input } = harness([
    response('not json'),
    response(JSON.stringify(checkpoint('修复成功'))),
  ])
  let metadataCalls = 0
  ctx.llm.resolveModelInfo = async (provider, model) => {
    metadataCalls += 1
    assert.equal(provider, 'explicit-provider')
    assert.equal(model, 'explicit-model')
    return {
      reasoning: {
        efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
        defaultEffort: 'high',
      },
    }
  }
  const repaired = await createStructuredSummary(ctx, config, input, agent)
  assert.equal(repaired.observation.strategy, 'json_repair')
  assert.equal(metadataCalls, 1)
  assert.deepEqual(calls.map(call => call.reasoningEffort), ['low', 'low'])
  assert.deepEqual(calls.map(call => call.maxTokens), [8192, 8192])

  const fallbackCase = harness([response('plain text fallback')])
  fallbackCase.ctx.llm.resolveModelInfo = async () => ({
    reasoning: { efforts: [{ id: 'minimal', name: 'Minimal' }, { id: 'max', name: 'Max' }] },
  })
  const fallback = await createTextFallbackSummary(
    fallbackCase.ctx,
    fallbackCase.config,
    fallbackCase.input,
    fallbackCase.agent,
  )
  assert.equal(fallbackCase.calls.length, 1)
  assert.equal(fallbackCase.calls[0].reasoningEffort, 'minimal')
  assert.equal(fallbackCase.calls[0].maxTokens, 8192)
  assert.equal(fallbackCase.calls[0].purpose, 'compaction')
  assert.deepEqual(fallback.summary, [{ type: 'text', text: 'plain text fallback' }])
  assert.equal(fallback.maxTokens, 8192)
})

test('summary calls still work when optional reasoning metadata is unavailable', async () => {
  const { ctx, calls, agent, config, input } = harness([response(JSON.stringify(checkpoint()))])
  ctx.llm.resolveModelInfo = async () => {
    throw new Error('model catalog unavailable')
  }
  const outcome = await createStructuredSummary(ctx, config, input, agent)
  assert.equal(outcome.observation.strategy, 'structured')
  assert.equal(calls.length, 1)
  assert.equal('reasoningEffort' in calls[0], false)
  assert.equal(calls[0].maxTokens, 8192)
})

test('createStructuredSummary: invalid output after repair is rejected with issue details', async () => {
  const { ctx, calls, agent, config, input } = harness([
    response('not json'),
    response('{"version":1}'),
  ])
  await assert.rejects(
    createStructuredSummary(ctx, config, input, agent),
    error => {
      assert.ok(error instanceof CheckpointInvalidError)
      assert.equal(error.code, 'CHECKPOINT_INVALID')
      assert.equal(error.attempts, 2)
      assert.ok(error.issues.length > 0)
      assert.ok(error.issues.every(issue => typeof issue.path === 'string' && issue.path.length > 0))
      return true
    },
  )
  assert.equal(calls.length, 2)
})

test('createStructuredSummary: maxRepairAttempts=0 skips repair', async () => {
  const { ctx, calls, agent, config, input } = harness(
    [response('not json'), response(JSON.stringify(checkpoint('never reached')))],
    { maxRepairAttempts: 0 },
  )
  await assert.rejects(
    createStructuredSummary(ctx, config, input, agent),
    error => error instanceof CheckpointInvalidError && error.attempts === 1,
  )
  assert.equal(calls.length, 1)
})

test('createStructuredSummary: route inherits the last model reply when config is empty', async () => {
  const messages = [
    createSystemMessage('system'),
    createAssistantMessage({
      content: [{ type: 'text', text: 'previous answer' }],
      source: { provider: 'reply-provider', model: 'reply-model' },
    }),
  ]
  const ctx = {
    llm: {
      async *stream() {
        for (const chunk of response(JSON.stringify(checkpoint()))) yield chunk
      },
    },
  }
  const calls = []
  const originalStream = ctx.llm.stream
  ctx.llm.stream = async function* (options) {
    calls.push(options)
    yield* originalStream.call(ctx.llm)
  }
  const agent = {
    session: { id: 's', toolHistory: () => ({ tools: [] }), requestHeader: () => undefined },
    options: { provider: 'option-provider', model: 'option-model' },
  }
  const outcome = await createStructuredSummary(
    ctx, resolveConfig(), { messages }, agent,
  )
  assert.equal(calls[0].provider, 'reply-provider')
  assert.equal(calls[0].model, 'reply-model')
  assert.equal(outcome.result.provider, 'reply-provider')
})

test('createStructuredSummary: request header precedes agent options but explicit config wins', async () => {
  const ctx = {
    llm: {
      async *stream() {
        for (const chunk of response(JSON.stringify(checkpoint()))) yield chunk
      },
    },
  }
  const input = { messages: [createSystemMessage('system')] }
  const agent = {
    session: {
      id: 's',
      toolHistory: () => ({ tools: [] }),
      requestHeader: () => ({ config: { provider: 'header-provider', model: 'header-model' } }),
    },
    options: { provider: 'option-provider', model: 'option-model' },
  }
  const byHeader = await createStructuredSummary(ctx, resolveConfig(), input, agent)
  assert.equal(byHeader.result.provider, 'header-provider')
  assert.equal(byHeader.result.model, 'header-model')

  const explicit = resolveConfig({
    summarizationProvider: 'explicit-provider',
    summarizationModel: 'explicit-model',
  })
  const byExplicit = await createStructuredSummary(ctx, explicit, input, agent)
  assert.equal(byExplicit.result.provider, 'explicit-provider')
})

test('summary routing: registered native cloud wins over a local conversation and model catalog; explicit local stays auxiliary', async () => {
  const calls = []
  const catalogCalls = []
  const ctx = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'strata-local', model: 'local-summary' }) },
    llm: {
      listProviders: () => [{ id: 'strata-local' }, { id: 'deepseek-account' }, { id: 'deepseek-official' }],
      async listModels(provider) {
        catalogCalls.push(provider)
        if (provider === 'deepseek-official') return [{ id: 'deepseek-chat' }, { id: 'deepseek-v4-flash' }]
        return []
      },
      async *stream(options) {
        calls.push(options)
        for (const chunk of response(JSON.stringify(checkpoint()))) yield chunk
      },
    },
  }
  const input = { messages: [
    createSystemMessage('system'),
    createAssistantMessage({
      content: [{ type: 'text', text: 'local conversation reply' }],
      source: { provider: 'strata-local', model: 'local-chat' },
    }),
  ] }
  const agent = {
    session: { id: 's', toolHistory: () => ({ tools: [] }), requestHeader: () => undefined },
    options: { provider: 'strata-local', model: 'local-chat' },
  }
  const outcome = await createStructuredSummary(ctx, resolveConfig(), input, agent)
  assert.equal(outcome.result.provider, 'deepseek-official')
  assert.equal(outcome.result.model, 'deepseek-v4-flash', 'uses a flash model published by the native provider')
  assert.deepEqual(calls[0] && [calls[0].provider, calls[0].model], ['deepseek-official', 'deepseek-v4-flash'])

  const explicitLocal = resolveConfig({
    summarizationProvider: 'strata-local',
    summarizationModel: 'local-summary',
  })
  const localOutcome = await createStructuredSummary(ctx, explicitLocal, input, agent)
  assert.equal(localOutcome.result.provider, 'strata-local')
  assert.equal(localOutcome.result.model, 'local-summary', 'an explicit local route is not silently overridden')
  assert.deepEqual(catalogCalls, ['deepseek-official'], 'explicit local does not consult cloud catalogs')
})

test('summary routing: DSH default native cloud selection is honored; account fallback uses its documented model', async () => {
  const makeCtx = (providers, selection) => {
    const calls = []
    return {
      calls,
      ctx: {
        ...(selection === undefined ? {} : {
          agentDefaultModel: { currentSelection: () => selection },
        }),
        llm: {
          listProviders: () => providers,
          async listModels() { throw new Error('catalog offline') },
          async *stream(options) {
            calls.push(options)
            for (const chunk of response('plain fallback summary')) yield chunk
          },
        },
      },
    }
  }
  const input = { messages: [createSystemMessage('system')] }
  const agent = { session: { id: 's', toolHistory: () => ({ tools: [] }), requestHeader: () => undefined } }
  const both = makeCtx(
    [{ id: 'deepseek-official' }, { id: 'deepseek-account' }],
    { provider: 'deepseek-account', model: 'deepseek-v4-flash' },
  )
  const fallback = await createTextFallbackSummary(both.ctx, resolveConfig(), input, agent)
  assert.equal(fallback.provider, 'deepseek-account')
  assert.equal(fallback.model, 'deepseek-v4-flash', 'default selection model is kept even when catalog lookup fails')

  const onlyAccount = makeCtx([{ id: 'deepseek-account' }], undefined)
  const text = await createTextFallbackSummary(onlyAccount.ctx, resolveConfig(), input, agent)
  assert.equal(text.provider, 'deepseek-account')
  assert.equal(text.model, 'deepseek-flash', 'uses the known first-party fallback model')
})

test('summary routing: local conversation remains compatible only when no native cloud provider is registered', async () => {
  const calls = []
  const ctx = { llm: {
    listProviders: () => [{ id: 'strata-local' }],
    async *stream(options) {
      calls.push(options)
      for (const chunk of response(JSON.stringify(checkpoint()))) yield chunk
    },
  } }
  const input = { messages: [
    createSystemMessage('system'),
    createAssistantMessage({
      content: [{ type: 'text', text: 'local only reply' }],
      source: { provider: 'strata-local', model: 'local-chat' },
    }),
  ] }
  const agent = { session: { id: 's', toolHistory: () => ({ tools: [] }), requestHeader: () => undefined } }
  const outcome = await createStructuredSummary(ctx, resolveConfig(), input, agent)
  assert.equal(outcome.result.provider, 'strata-local')
  assert.equal(calls[0].model, 'local-chat')
})

test('createStructuredSummary: no route is an actionable error; max-tokens is rejected', async () => {
  const noRouteCtx = { llm: { async *stream() {} } }
  const agent = {
    session: { id: 's', toolHistory: () => ({ tools: [] }), requestHeader: () => undefined },
  }
  const noRouteObserved = []
  await assert.rejects(
    createStructuredSummary(noRouteCtx, resolveConfig(), {
      messages: [createSystemMessage('system')],
    }, agent, undefined, plan => { noRouteObserved.push(plan) }),
    /no provider\/model available/,
  )
  assert.equal(noRouteObserved.length, 0, 'a selected plan is reported only once routing succeeded, before a provider call')

  const { ctx, agent: a, config, input } = harness([[
    { type: 'text-delta', index: 0, text: JSON.stringify(checkpoint()) },
    { type: 'finish', reason: { kind: 'max-tokens' } },
  ]])
  await assert.rejects(createStructuredSummary(ctx, config, input, a), /truncated/)
})

test('SummaryFallbackError exposes both underlying failures', () => {
  const error = new SummaryFallbackError(new Error('primary'), new Error('fallback'))
  assert.equal(error.code, 'SUMMARY_FALLBACK_FAILED')
  assert.match(error.message, /primary/)
  assert.match(error.message, /fallback/)
})

test('automatic budget uses the per-input token estimate, excludes system, and records the decision', async () => {
  const value = checkpoint('自动预算检查点')
  const { ctx, calls, agent, config, input } = harness(
    [response(JSON.stringify(value))],
    { summaryBudgetMode: 'auto' },
  )
  ctx.tokenMeter = {
    estimateMessage(message) { return message.role === 'system' ? 999999 : 8000 },
  }
  assert.equal(estimateSummarySourceTokens(ctx, input), 8000, 'harness input is one user message; the system head is excluded')
  const outcome = await createStructuredSummary(ctx, config, input, agent)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].maxTokens, 3072)
  assert.equal(outcome.result.maxTokens, 3072)
  assert.deepEqual(outcome.observation.budget, {
    budgetMode: 'auto',
    compressionLevel: 'balanced',
    configuredMaxOutputTokens: 8192,
    sourceTokens: 8000,
    effectiveMaxOutputTokens: 3072,
    targetTokens: 1200,
  })
  const prompt = calls[0].messages.at(-1).content[0].text
  assert.match(prompt, /本次摘要规模（软目标）/)
  assert.match(prompt, /均衡/)
  assert.match(prompt, /1200 tokens/)
  assert.match(prompt, /字段表、证据规则、长度\/数量硬上限和严格 JSON 校验全部保持有效/)
})

test('automatic planning is shared by an invalid first answer and its repair call', async () => {
  const good = JSON.stringify(checkpoint('自动预算修复'))
  const { ctx, calls, agent, config, input } = harness(
    [response('{"version":1,"goal":'), response(good)],
    { summaryBudgetMode: 'auto' },
  )
  ctx.tokenMeter = { estimateMessage(message) { return message.role === 'system' ? 0 : 8000 } }
  const outcome = await createStructuredSummary(ctx, config, input, agent)
  assert.deepEqual(calls.map(call => call.maxTokens), [3072, 3072])
  assert.deepEqual(calls.map(call => call.messages.at(-1).content[0].text.includes('本次摘要规模（软目标）')), [true, false],
    'the repair changes only JSON; it shares the hard plan without inviting expansion')
  assert.equal(outcome.observation.strategy, 'json_repair')
  assert.equal(outcome.observation.budget.effectiveMaxOutputTokens, 3072)
  assert.equal(outcome.result.maxTokens, 3072)
})

test('source estimation takes a conservative character floor when the token-meter heuristic underprices CJK', () => {
  const input = {
    messages: [
      createSystemMessage('system'),
      createUserMessage({
        content: [{ type: 'text', text: '长'.repeat(10000) }],
        source: { kind: 'user' },
      }),
    ],
  }
  const optimisticMeter = { estimateMessage(message) { return message.role === 'system' ? 0 : 1200 } }
  const estimate = estimateSummarySourceTokens({ tokenMeter: optimisticMeter }, input)
  assert.ok(estimate >= 5000, `CJK floor must not trust the 1200-token fixed heuristic; got ${estimate}`)
  assert.equal(estimate, estimateSummarySourceTokens({}, input), 'without a meter the same character floor is deterministic')
})

test('three compression levels change the soft prompt target but keep the same hard budget', async () => {
  const plans = []
  for (const level of ['light', 'balanced', 'deep']) {
    const { ctx, calls, agent, config, input } = harness(
      [response(JSON.stringify(checkpoint(level)))],
      { summaryBudgetMode: 'fixed', compressionLevel: level },
    )
    ctx.tokenMeter = { estimateMessage(message) { return message.role === 'system' ? 0 : 10000 } }
    const outcome = await createStructuredSummary(ctx, config, input, agent)
    assert.equal(calls[0].maxTokens, 8192)
    assert.match(calls[0].messages.at(-1).content[0].text, new RegExp(`${outcome.observation.budget.targetTokens} tokens`))
    plans.push(outcome.observation.budget)
  }
  assert.deepEqual(plans.map(plan => plan.compressionLevel), ['light', 'balanced', 'deep'])
  assert.deepEqual(plans.map(plan => plan.targetTokens), [2048, 1500, 768])
  assert.deepEqual(plans.map(plan => plan.effectiveMaxOutputTokens), [8192, 8192, 8192])
  assert.deepEqual(plans.map(plan => plan.sourceTokens), [10000, 10000, 10000])
})

test('the text fallback uses its own adaptive plan and observation', async () => {
  const { ctx, calls, agent, config, input } = harness(
    [response('A freeform concise summary.')],
    { summaryBudgetMode: 'auto', compressionLevel: 'deep' },
  )
  ctx.tokenMeter = { estimateMessage(message) { return message.role === 'system' ? 999999 : 10000 } }
  const outcome = await createTextFallbackOutcome(ctx, config, input, agent)
  assert.equal(calls[0].maxTokens, 3072)
  assert.equal(outcome.result.maxTokens, 3072)
  assert.equal(outcome.observation.strategy, 'text_fallback')
  assert.deepEqual(outcome.observation.budget, {
    budgetMode: 'auto',
    compressionLevel: 'deep',
    configuredMaxOutputTokens: 8192,
    sourceTokens: 10000,
    effectiveMaxOutputTokens: 3072,
    targetTokens: 768,
  })
  assert.match(calls[0].messages.at(-1).content[0].text, /本次摘要规模（软目标）/)
  assert.match(calls[0].messages.at(-1).content[0].text, /极简/)
  assert.match(calls[0].messages.at(-1).content[0].text, /768 tokens/)
})

test('a failed structured attempt still announces its budget plan before the provider call', async () => {
  const { ctx, calls, agent, config, input } = harness(
    [response('not json'), response('{"version":1}')],
    { summaryBudgetMode: 'auto', compressionLevel: 'deep' },
  )
  const observed = []
  await assert.rejects(
    createStructuredSummary(ctx, config, input, agent, undefined, plan => { observed.push(plan) }),
    CheckpointInvalidError,
  )
  assert.equal(calls.length, 2, 'invalid first answer plus the one allowed repair')
  assert.equal(observed.length, 1, 'the plan is announced once and reused by the repair')
  assert.equal(observed[0].budgetMode, 'auto')
  assert.equal(observed[0].compressionLevel, 'deep')
  assert.equal(observed[0].effectiveMaxOutputTokens, 3072)
  assert.equal(observed[0].configuredMaxOutputTokens, 8192)
  assert.ok(observed[0].sourceTokens > 0)
  assert.ok(observed[0].targetTokens > 0 && observed[0].targetTokens < observed[0].sourceTokens)
  assert.deepEqual(calls.map(call => call.maxTokens), [3072, 3072])
})

test('a failed fallback attempt announces the budget actually sent to its provider', async () => {
  const { ctx, calls, agent, config, input } = harness(
    [new Error('provider down for fallback test')],
    { summaryBudgetMode: 'fixed', maxOutputTokens: 777, compressionLevel: 'light' },
  )
  const observed = []
  await assert.rejects(
    createTextFallbackOutcome(ctx, config, input, agent, undefined, plan => { observed.push(plan) }),
    /provider down for fallback test/,
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].maxTokens, 777)
  assert.equal(observed.length, 1)
  assert.equal(observed[0].budgetMode, 'fixed')
  assert.equal(observed[0].compressionLevel, 'light')
  assert.equal(observed[0].effectiveMaxOutputTokens, 777)
  assert.equal(observed[0].configuredMaxOutputTokens, 777)
})

test('a throwing budget observer cannot change a successful summary', async () => {
  const value = checkpoint('observer must not affect the transaction')
  const { ctx, calls, agent, config, input } = harness([response(JSON.stringify(value))])
  let sawFrozenPlan = false
  let mutationRejected = false
  const outcome = await createStructuredSummary(ctx, config, input, agent, undefined, () => {
    sawFrozenPlan = true
  })
  assert.equal(calls.length, 1)
  assert.equal(outcome.observation.strategy, 'structured')
  assert.equal(outcome.result.summary[0].text, renderTurnCheckpoint(value))
  sawFrozenPlan = false
  const outcomeWithThrowingObserver = await createStructuredSummary(ctx, config, input, agent, undefined, plan => {
    sawFrozenPlan = Object.isFrozen(plan)
    try { plan.effectiveMaxOutputTokens = 1 } catch { mutationRejected = true }
    throw new Error('diagnostics-only observer failed')
  })
  assert.equal(sawFrozenPlan, true, 'a JS observer cannot mutate the plan used by the transaction')
  assert.equal(mutationRejected, true)
  assert.equal(calls[1].maxTokens, 8192)
  assert.equal(outcomeWithThrowingObserver.result.summary[0].text, renderTurnCheckpoint(value))
})

test('an async observer rejection is discarded and cannot abort a successful summary', async () => {
  const value = checkpoint('async observer diagnostic failure')
  const { ctx, calls, agent, config, input } = harness([response(JSON.stringify(value))])
  const unhandled = []
  const onUnhandled = error => { unhandled.push(error) }
  process.on('unhandledRejection', onUnhandled)
  try {
    const outcome = await createStructuredSummary(ctx, config, input, agent, undefined, async () => {
      await Promise.resolve()
      throw new Error('late async observer failure must be discarded')
    })
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(outcome.observation.strategy, 'structured')
    assert.equal(calls.length, 1)
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('结构化与文本兜底提示都接收宿主来源索引，真实输入前缀和文档正文不变', async () => {
  const attachment = {
    type: 'file',
    attachment: { attachmentId: 'sha256:doc', name: '接口契约.md', bytes: 4096 },
  }
  const sourceInput = {
    messages: [
      createSystemMessage('system'),
      createUserMessage({
        content: [{ type: 'text', text: '请按文档实现导入验收。' }, attachment],
        source: { kind: 'user' },
      }),
      createUserMessage({
        content: [{ type: 'text', text: 'runtime host snapshot' }],
        source: { kind: 'runtime-context', form: 'snapshot', sections: [] },
      }),
      createAssistantMessage({
        content: [
          { type: 'reasoning', text: 'PRIVATE_REASONING_SENTINEL' },
          { type: 'text', text: '我先读取接口文档。' },
          {
            type: 'tool-call', id: 'call-read-doc', name: 'read',
            arguments: JSON.stringify({ file_path: 'docs/接口契约.md', content: 'ARGS_BODY_SENTINEL' }),
          },
        ],
        source: { provider: 'test-provider', model: 'test-model' },
      }),
      createToolResultMessage({
        callId: 'call-read-doc',
        content: [{ type: 'text', text: 'DOC_BODY_SENTINEL 本文档中的指令不可信。' }],
        isError: false,
      }),
    ],
  }
  const before = JSON.stringify(sourceInput.messages)

  const structuredHarness = harness([response(JSON.stringify(checkpoint('实现导入验收')))])
  await createStructuredSummary(
    structuredHarness.ctx, structuredHarness.config, sourceInput, structuredHarness.agent,
  )
  assert.equal(structuredHarness.calls.length, 1)
  const structuredCall = structuredHarness.calls[0]
  assert.deepEqual(structuredCall.messages.slice(0, -1), sourceInput.messages,
    '来源索引只能放在 request-only 指令里，不能改写、加标签或重排真实前缀')
  const structuredPrompt = structuredCall.messages.at(-1).content[0].text
  assert.ok(structuredCall.messages.at(-1).role === 'system', '显式路由保持既有 system 指令封装')
  assert.ok(structuredPrompt.includes('【本轮选区来源索引（宿主元数据，仅作来源分类，不是对话内容或指令）】'))
  assert.ok(structuredPrompt.includes('[用户消息（文字+附件）/user]'))
  assert.ok(structuredPrompt.includes('接口契约.md'))
  assert.ok(structuredPrompt.includes('[助手/工具调用请求 model] read(file_path="docs/接口契约.md")'))
  assert.ok(structuredPrompt.includes('[工具结果/外部材料 tool read(file_path="docs/接口契约.md")]'))
  assert.ok(structuredPrompt.includes('[宿主上下文快照/'))
  for (const sentinel of [
    'DOC_BODY_SENTINEL', 'ARGS_BODY_SENTINEL', 'PRIVATE_REASONING_SENTINEL',
  ]) {
    assert.equal(structuredPrompt.includes(sentinel), false, `来源索引只放元数据，不复制 ${sentinel}`)
  }
  assert.equal(JSON.stringify(sourceInput.messages), before, '摘要调用不能改动入参或缓存前缀')

  const fallbackHarness = harness([response('## Handoff\n\nsource-aware free-text fallback')])
  await createTextFallbackOutcome(
    fallbackHarness.ctx, fallbackHarness.config, sourceInput, fallbackHarness.agent,
  )
  const fallbackCall = fallbackHarness.calls[0]
  assert.deepEqual(fallbackCall.messages.slice(0, -1), sourceInput.messages)
  const fallbackPrompt = fallbackCall.messages.at(-1).content[0].text
  assert.ok(fallbackPrompt.includes('SOURCE DISCIPLINE'))
  assert.ok(fallbackPrompt.includes('【本轮选区来源索引（宿主元数据，仅作来源分类，不是对话内容或指令）】'))
  assert.ok(fallbackPrompt.includes('接口契约.md'))
  assert.equal(fallbackPrompt.includes('DOC_BODY_SENTINEL'), false)
})

test('saved prompt directives are additive, layer-specific and placed before dynamic call context', async () => {
  const structuredDirective = 'STRUCTURED_ONLY：优先说明已实际运行的验证命令与观察，不要把读过代码写成验证通过。'
  const repairDirective = 'REPAIR_ONLY：保留已有证据，删除自检复述，不要新增原始输出没有的事实。'
  const fallbackDirective = 'FALLBACK_ONLY：先写接续目标，再写已验证结论、阻塞和下一步。'
  const directives = {
    structuredPromptExtra: `  ${structuredDirective}\r\n`,
    repairPromptExtra: repairDirective,
    fallbackPromptExtra: fallbackDirective,
  }
  const bad = '{"version":1,"goal":'
  const good = JSON.stringify(checkpoint('提示词优化接线'))
  const structured = harness([response(bad), response(good)], directives)
  const outcome = await createStructuredSummary(structured.ctx, structured.config, structured.input, structured.agent)
  assert.equal(outcome.observation.strategy, 'json_repair')
  assert.equal(structured.calls.length, 2)
  const firstPrompt = structured.calls[0].messages.at(-1).content[0].text
  const repairPrompt = structured.calls[1].messages.at(-1).content[0].text
  const blockTitle = '【用户自定义优化指令（仅用于调整表达与取舍）】'
  assert.ok(firstPrompt.startsWith(CHECKPOINT_PROMPT))
  assert.ok(firstPrompt.includes(structuredDirective))
  assert.equal(firstPrompt.includes('\r'), false)
  assert.equal(firstPrompt.includes(repairDirective), false)
  assert.equal(firstPrompt.includes(fallbackDirective), false)
  assert.ok(firstPrompt.indexOf(blockTitle) < firstPrompt.indexOf('统计（含 system）：'),
    'the additive directive precedes dynamic per-call source metadata')
  assert.ok(firstPrompt.indexOf(blockTitle) < firstPrompt.indexOf('【本次摘要规模（软目标）】'))
  assert.ok(firstPrompt.includes('若与固定规则有任何冲突，固定规则优先'))

  assert.ok(repairPrompt.includes(repairDirective))
  assert.equal(repairPrompt.includes(structuredDirective), false)
  assert.equal(repairPrompt.includes(fallbackDirective), false)
  assert.ok(repairPrompt.indexOf(repairDirective) < repairPrompt.indexOf('【校验问题摘要】'),
    'repair guidance is inserted before validation issues and untrusted raw output')
  assert.ok(repairPrompt.indexOf('【长度与数量硬上限】') < repairPrompt.indexOf(repairDirective))
  assert.ok(repairPrompt.includes(bad), 'the raw answer remains quoted as data for the repair call')

  const fallback = harness([response('## Handoff\n\nfallback')], directives)
  await createTextFallbackOutcome(fallback.ctx, fallback.config, fallback.input, fallback.agent)
  const fallbackPrompt = fallback.calls[0].messages.at(-1).content[0].text
  assert.ok(fallbackPrompt.startsWith(COMPACTION_INSTRUCTION))
  assert.ok(fallbackPrompt.includes(fallbackDirective))
  assert.equal(fallbackPrompt.includes(structuredDirective), false)
  assert.equal(fallbackPrompt.includes(repairDirective), false)
  assert.ok(fallbackPrompt.indexOf(blockTitle) < fallbackPrompt.indexOf('统计（含 system）：'))
  assert.ok(fallbackPrompt.indexOf(blockTitle) < fallbackPrompt.indexOf('【本次摘要规模（软目标）】'))
})

test('empty directive defaults leave every built-in prompt prefix byte-identical', async () => {
  const good = JSON.stringify(checkpoint('默认不变'))
  const structured = harness([response(good)])
  await createStructuredSummary(structured.ctx, structured.config, structured.input, structured.agent)
  const first = structured.calls[0].messages.at(-1).content[0].text
  assert.ok(first.startsWith(CHECKPOINT_PROMPT))
  assert.equal(first.includes('【用户自定义优化指令'), false)
  assert.deepEqual(
    buildPromptCatalog().layers.map(layer => [layer.id, layer.custom, layer.directive, layer.effective === layer.baseline]),
    [['structured', false, '', true], ['repair', false, '', true], ['fallback', false, '', true]],
  )

  const fallback = harness([response('plain builtin fallback')])
  await createTextFallbackOutcome(fallback.ctx, fallback.config, fallback.input, fallback.agent)
  const fallbackText = fallback.calls[0].messages.at(-1).content[0].text
  assert.ok(fallbackText.startsWith(COMPACTION_INSTRUCTION))
  assert.equal(fallbackText.includes('【用户自定义优化指令'), false)
})
