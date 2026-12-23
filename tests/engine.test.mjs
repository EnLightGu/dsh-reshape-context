import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import { Session } from '@deepseek-ai/dsh-session-store'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { SessionId, checkSessionLog } from '@deepseek-ai/dsh-session'
import {
  createAssistantMessage,
  createSystemMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'
import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction'

import { ReshapeContextEngine } from '../lib/engine.js'
import { StagedSummaryBudgetError } from '../lib/summarize.js'
import { isReplySummaryTooShort } from '../lib/reply-checkpoint.js'
import { forgetReplySummary, lookupReplySummary } from '../lib/subagent-reply.js'

function makeCheckpoint(goal) {
  return {
    version: 1,
    summary: goal,
  }
}

function chunksFor(text) {
  return [
    { type: 'text-delta', index: 0, text },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function assistantReply(turn) {
  return `assistant turn ${turn}: the final answer reports the concrete result, file path, command, `
    + 'and remaining limitation in enough detail to make a normal reply summary worthwhile. '
    + 'It repeats the verified outcome for the user and keeps the original question out of scope.'
}

function makeSession(id = 'engine-test') {
  const sessionId = SessionId(id)
  const log = checkSessionLog(sessionId, undefined, undefined, undefined, 'snapshot')
  const data = new ArraySessionData(log, {
    getState() { return undefined },
    getStates() { return { entries: {} } },
  })
  const session = Session.fromData(data, { mode: 'create' })
  // The fake projection service has no tool-history state registered.
  session.toolHistory = () => ({ tools: [], updates: [] })
  const sys = session.append('system/message', {
    turn: 0,
    step: 0,
    message: createSystemMessage('Engine test system prompt.'),
  }, { surfaceOp: 'append' })
  return { session, sys }
}

function addTurn(session, turn, text = assistantReply(turn)) {
  session.append('turn/start', { turn })
  const user = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: `user turn ${turn}` }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn, step: 1 })
  const assistant = session.append('assistant/message', {
    turn,
    step: 1,
    message: createAssistantMessage({
      content: [{ type: 'text', text }],
      source: { provider: 'engine-provider', model: 'engine-model' },
    }),
    stream: [],
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 })
  return { user: user.seq, assistant: assistant.seq }
}

function makeEngine(calls, responseFor, options = {}) {
  const ctx = options.ctx ?? new Context()
  const logs = options.logs ?? []
  const originalInfo = ctx.logger.info
  ctx.logger.info = message => {
    logs.push(String(message))
    return originalInfo.call(ctx.logger, message)
  }
  if (options.ctx === undefined) {
    const meter = {
      measure(session) {
        return {
          nodes: session.surface.nodes.map(seq => ({ seq, tokens: 100, heuristicTokens: 100 })),
        }
      },
      estimateMessage() { return 10 },
    }
    ctx.provide('tokenMeter', meter)
    ctx.provide('llm', {
      async *stream(streamOptions) {
        calls.push(streamOptions)
        const text = responseFor(streamOptions, calls.length - 1)
        if (text instanceof Error) throw text
        for (const chunk of chunksFor(text)) yield chunk
      },
    })
    ctx.provide('sessions', { async flush() {} })
    ctx.provide('sessionProjections', {
      register() { return { stateOf() { return undefined } } },
    })
    if (options.commands !== undefined) ctx.provide('commands', options.commands)
  }
  const engine = new ReshapeContextEngine(ctx, {
    summarizationProvider: 'engine-provider',
    summarizationModel: 'engine-model',
    timeoutMs: 5000,
    ...(options.config ?? {}),
  })
  return { ctx, engine, logs }
}

const signal = () => new AbortController().signal

test('turn-stopping compacts only the final assistant reply and keeps the turn open for turn/end', async () => {
  const { session, sys } = makeSession()
  const t1 = addTurn(session, 1)
  const calls = []
  const { engine, logs } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('完成第一轮')))
  const agent = { session, options: { provider: 'engine-provider', model: 'engine-model' } }
  await engine.onTurnStopping(agent, 1, signal())

  assert.equal(calls.length, 1)
  assert.equal(session.surface.nodes.length, 3)
  assert.equal(session.surface.nodes[0], sys.seq)
  assert.equal(session.surface.nodes[1], t1.user, 'the user question must stay on the surface')
  const cp1 = session.surface.nodes[2]
  assert.notEqual(cp1, t1.user)
  assert.notEqual(cp1, t1.assistant)
  const cpEvent = session.eventAt(cp1)
  assert.equal(cpEvent.type, 'user/message')
  assert.equal(cpEvent.surfaceOp.op, 'replace')
  assert.equal(cpEvent.surfaceOp.startSeq, t1.assistant)
  assert.equal(cpEvent.surfaceOp.endSeq, t1.assistant)
  assert.equal(isCompactCheckpointSource(cpEvent.data.source), true)

  const types = (await session.readEvents()).map(event => event.type)
  assert.ok(types.includes('compaction/start'))
  assert.ok(types.includes('compaction/summary'))
  assert.ok(types.includes('compaction/end'))
  assert.ok(!types.includes('turn/end'), 'the engine must not close the turn itself')
  assert.ok(logs.some(line => line.includes('"outcome":"compacted"') && line.includes('"trigger":"turn-stopping"')))
})

test('successful repaired summary trace records issue counts and output size without raw text', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  const calls = []
  const repaired = JSON.stringify(makeCheckpoint('修复后通过'))
  let callIndex = 0
  const { engine, logs } = makeEngine(calls, () => (callIndex++ === 0 ? '{"version":1}' : repaired))
  const agent = { session, options: { provider: 'engine-provider', model: 'engine-model' } }

  await engine.onTurnStopping(agent, 1, signal())
  assert.equal(calls.length, 2)
  const compacted = logs
    .filter(line => line.startsWith('reshape-context {'))
    .map(line => JSON.parse(line.slice('reshape-context '.length)))
    .find(record => record.trigger === 'turn-stopping' && record.outcome === 'compacted')
  assert.ok(compacted)
  assert.equal(compacted.strategy, 'reply_summary_repair')
  assert.equal(compacted.attempts, 2)
  assert.ok(compacted.initialIssues > 0)
  assert.equal(compacted.finalIssues, 0)
  assert.equal(compacted.rawOutputChars, repaired.length)
  assert.equal('rawOutput' in compacted, false)
  assert.equal(JSON.stringify(compacted).includes('修复后通过'), false)
})

test('two consecutive turns produce two checkpoints; the older one is never swallowed', async () => {
  const { session, sys } = makeSession()
  addTurn(session, 1)
  const calls = []
  const goals = ['turn 1 checkpoint', 'turn 2 checkpoint']
  const { engine } = makeEngine(calls, (_options, index) => JSON.stringify(makeCheckpoint(goals[index] ?? 'unused')))
  const agent = { session, options: { provider: 'engine-provider', model: 'engine-model' } }

  await engine.onTurnStopping(agent, 1, signal())
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const cp1 = session.surface.nodes[2]
  const t2 = addTurn(session, 2)
  await engine.onTurnStopping(agent, 2, signal())
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

  const nodes = [...session.surface.nodes]
  assert.equal(nodes.length, 5)
  assert.equal(nodes[0], sys.seq)
  assert.equal(nodes[2], cp1)
  assert.equal(nodes[3], t2.user)
  assert.notEqual(nodes[4], cp1)
  const cp2 = session.eventAt(nodes[4])
  assert.equal(cp2.surfaceOp.op, 'replace')
  assert.equal(cp2.surfaceOp.startSeq, t2.assistant)
  assert.equal(cp2.surfaceOp.endSeq, t2.assistant)
  assert.ok(!cp2.sourceEventSeqs.includes(cp1), 'turn 2 transaction must not shadow checkpoint 1')

  const checkpointTexts = nodes.filter(seq => {
    const event = session.eventAt(seq)
    return event.type === 'user/message' && isCompactCheckpointSource(event.data.source)
  }).map(seq => {
    const event = session.eventAt(seq)
    return event.data.content.map(block => block.text ?? '').join('')
  })
  assert.ok(checkpointTexts[0].includes('turn 1 checkpoint'))
  assert.ok(checkpointTexts[1].includes('turn 2 checkpoint'))
})

test('a second turn-stopping observer skips the checkpoint just committed', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  const calls = []
  const { engine, logs } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('single checkpoint')))
  const agent = { session, options: { provider: 'engine-provider', model: 'engine-model' } }

  await engine.onTurnStopping(agent, 1, signal())
  await engine.onTurnStopping(agent, 1, signal())

  assert.equal(calls.length, 1, 'the already-compacted turn must not trigger another LLM call')
  assert.equal(session.surface.nodes.length, 3)
  assert.ok(logs.some(line => line.includes('"reason":"already_compacted"')))
})

test('turn-stopping errors are contained and never close the turn', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  const calls = []
  const { engine, logs } = makeEngine(calls, () => new Error('llm unavailable for test'), {
    config: {
      summaryBudgetMode: 'fixed',
      maxOutputTokens: 777,
      compressionLevel: 'deep',
    },
  })
  const agent = { session, options: { provider: 'engine-provider', model: 'engine-model' } }

  await engine.onTurnStopping(agent, 1, signal())
  assert.equal(calls.length, 1, 'the reply scene must not retry through a checkpoint fallback')
  const types = (await session.readEvents()).map(event => event.type)
  assert.ok(types.includes('compaction/start'))
  assert.ok(!types.includes('turn/end'))
  const end = (await session.readEvents()).filter(event => event.type === 'compaction/end').at(-1)
  assert.ok(end, 'failed transaction is closed in the log')
  assert.ok(end.data.error !== undefined)
  const failed = logs
    .filter(line => line.startsWith('reshape-context {'))
    .map(line => JSON.parse(line.slice('reshape-context '.length)))
    .find(record => record.trigger === 'turn-stopping' && record.outcome === 'failed')
  assert.ok(failed)
  assert.equal(failed.reason, 'failed')
  assert.equal(failed.summaryBudgetMode, 'fixed')
  assert.equal(failed.compressionLevel, 'deep')
  assert.equal(failed.summaryEffectiveMaxTokens, 777)
  assert.equal(failed.summaryConfiguredMaxTokens, 777)
  assert.ok(failed.sourceTokensEstimated > 0)
  assert.ok(failed.summaryTargetTokens > 0)
})

test('a staged auxiliary-call budget failure is not retried through the text fallback', async () => {
  const { session } = makeSession()
  const calls = []
  const { ctx, engine } = makeEngine(calls, () => 'EVIDENCE_NOTE', {
    config: { maxStagedCalls: 1, maxRepairAttempts: 0, summaryBudgetMode: 'fixed', maxOutputTokens: 1024 },
  })
  ctx.llm.resolveModelInfo = async () => ({
    context: { contextWindow: 16000 },
    reasoning: { efforts: [{ id: 'off', name: 'Off' }], defaultEffort: 'off' },
  })
  const messages = [
    createSystemMessage('engine staged-budget fixture'),
    ...['ALPHA', 'BETA', 'GAMMA'].map(marker => createAssistantMessage({
      content: [{ type: 'text', text: `${marker}\n${'evidence '.repeat(1600)}` }],
      source: { provider: 'engine-provider', model: 'engine-model' },
    })),
  ]
  const agent = { session, options: { provider: 'engine-provider', model: 'engine-model' } }
  await assert.rejects(
    engine.summarizeReply({ messages }, agent, signal()),
    error => error instanceof StagedSummaryBudgetError && error.usedCalls === 1 && error.maxCalls === 1,
  )
  assert.equal(calls.length, 1, 'the predictably capped fallback must not issue another staging call')
})

test('manual compactNow compacts the latest turn and is idempotent', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const calls = []
  const { engine } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('manual checkpoint')))
  const agent = {
    session,
    options: { provider: 'engine-provider', model: 'engine-model' },
    async runMaintenance(task) {
      return await task(signal())
    },
  }

  const result = await engine.compactNow(agent, new AbortController().signal)
  assert.ok(result)
  assert.equal(session.surface.nodes.length, 3)
  assert.equal(calls.length, 1)

  const again = await engine.compactNow(agent, new AbortController().signal)
  assert.equal(again, null)
  assert.equal(calls.length, 1, 'already compacted turn must not trigger another LLM call')
  assert.equal(session.surface.nodes.length, 3)
})

test('manual compactNow failure keeps the budget plan through the transaction error wrapper', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const calls = []
  const { engine, logs } = makeEngine(calls, () => new Error('manual provider unavailable'), {
    config: {
      summaryBudgetMode: 'fixed',
      maxOutputTokens: 611,
      compressionLevel: 'light',
    },
  })
  const agent = {
    session,
    options: { provider: 'engine-provider', model: 'engine-model' },
    async runMaintenance(task) {
      return await task(signal())
    },
  }
  const before = [...session.surface.nodes]
  await assert.rejects(engine.compactNow(agent, new AbortController().signal), /manual compaction/)
  assert.equal(calls.length, 1, 'the reply scene uses only its own prompt and captured plan')
  assert.deepEqual(session.surface.nodes, before)
  const failed = logs
    .filter(line => line.startsWith('reshape-context {'))
    .map(line => JSON.parse(line.slice('reshape-context '.length)))
    .find(record => record.trigger === 'manual' && record.outcome === 'failed')
  assert.ok(failed)
  assert.equal(failed.summaryBudgetMode, 'fixed')
  assert.equal(failed.compressionLevel, 'light')
  assert.equal(failed.summaryEffectiveMaxTokens, 611)
  assert.equal(failed.summaryConfiguredMaxTokens, 611)
  assert.ok(failed.sourceTokensEstimated > 0)
  assert.ok(failed.summaryTargetTokens > 0)
})

function liveConfig(initial) {
  const current = { ...initial }
  const ref = (key) => ({ get: () => current[key] })
  return {
    current,
    config: {
      enabled: ref('enabled'),
      maxOutputTokens: ref('maxOutputTokens'),
      summaryBudgetMode: ref('summaryBudgetMode'),
      compressionLevel: ref('compressionLevel'),
      maxRepairAttempts: ref('maxRepairAttempts'),
      timeoutMs: ref('timeoutMs'),
    },
  }
}

test('volatile control values are read live: off skips, on compacts with the new output budget', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  const calls = []
  const live = liveConfig({
    enabled: false, maxOutputTokens: 1600, summaryBudgetMode: 'fixed', compressionLevel: 'balanced',
    maxRepairAttempts: 1, timeoutMs: 5000,
  })
  const { engine, logs } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('live checkpoint')), {
    config: live.config,
  })
  const agent = { session, options: { provider: 'engine-provider', model: 'engine-model' } }

  await engine.onTurnStopping(agent, 1, signal())
  assert.equal(calls.length, 0, 'disabled turns must not call the summarization model')
  assert.ok(logs.some(line => line.includes('"reason":"disabled"')))
  assert.equal(session.surface.nodes.length, 3, 'the turn stays uncompacted while disabled')

  live.current.enabled = true
  live.current.maxOutputTokens = 777
  await engine.onTurnStopping(agent, 1, signal())
  assert.equal(calls.length, 1)
  assert.equal(calls[0].maxTokens, 777)
  assert.ok(logs.some(line => line.includes('"summaryBudgetMode":"fixed"')
    && line.includes('"compressionLevel":"balanced"')
    && line.includes('"summaryEffectiveMaxTokens":777')
    && line.includes('"summaryConfiguredMaxTokens":777')),
  'the success trace must explain which live mode chose the effective call cap')
  assert.equal(session.surface.nodes.length, 3)
})

test('preset-level engines follow the live controls shared by the host-level engine', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  const calls = []
  const live = liveConfig({
    enabled: false, maxOutputTokens: 1600, summaryBudgetMode: 'auto', compressionLevel: 'balanced',
    maxRepairAttempts: 1, timeoutMs: 5000,
  })
  const primary = makeEngine(calls, () => JSON.stringify(makeCheckpoint('host checkpoint')), {
    config: live.config,
  })
  const childCtx = primary.ctx.isolate(['compaction'])
  const second = makeEngine(calls, () => JSON.stringify(makeCheckpoint('preset checkpoint')), {
    ctx: childCtx,
    logs: primary.logs,
    config: { enabled: true, maxOutputTokens: 512, timeoutMs: 5000 },
  })
  const agent = { session, options: { provider: 'engine-provider', model: 'engine-model' } }

  await second.engine.onTurnStopping(agent, 1, signal())
  assert.equal(calls.length, 0, 'the preset-level engine must follow the shared disabled state')

  live.current.enabled = true
  live.current.maxOutputTokens = 777
  live.current.summaryBudgetMode = 'fixed'
  live.current.compressionLevel = 'deep'
  await second.engine.onTurnStopping(agent, 1, signal())
  assert.equal(calls.length, 1)
  assert.equal(calls[0].maxTokens, 777, 'the shared output budget wins over the preset row value')
  assert.ok(primary.logs.some(line => line.includes('"outcome":"compacted"')
    && line.includes('"summaryBudgetMode":"fixed"')
    && line.includes('"compressionLevel":"deep"')),
  'preset-level engines must follow the host shared budget mode and compression level')
  assert.equal(session.surface.nodes.length, 3)
})

test('runtime adaptive planning and trace record the estimated final-reply source without counting the system head', async () => {
  const sessionId = SessionId('engine-adaptive-test')
  const log = checkSessionLog(sessionId, undefined, undefined, undefined, 'snapshot')
  const data = new ArraySessionData(log, {
    getState() { return undefined },
    getStates() { return { entries: {} } },
  })
  const session = Session.fromData(data, { mode: 'create' })
  session.toolHistory = () => ({ tools: [], updates: [] })
  session.append('system/message', {
    turn: 0, step: 0, message: createSystemMessage('A huge system head that must not inflate the budget'),
  }, { surfaceOp: 'append' })
  addTurn(session, 1)
  const calls = []
  const ctx = new Context()
  ctx.provide('tokenMeter', {
    measure(target) {
      // The fake selected span is large enough to accept the synthetic
      // checkpoint; cap selection itself is driven by estimateMessage below.
      return { nodes: target.surface.nodes.map(seq => ({ seq, tokens: 100000, heuristicTokens: 100000 })) }
    },
    estimateMessage(message) {
      // A deliberately huge system estimate proves that only the selected
      // non-system turn text contributes to the adaptive source size.
      return message.role === 'system' ? 999999 : 8000
    },
  })
  const logs = []
  ctx.logger.info = message => { logs.push(String(message)) }
  ctx.provide('llm', {
    async *stream(options) {
      calls.push(options)
      yield* chunksFor(JSON.stringify(makeCheckpoint('adaptive checkpoint')))
    },
  })
  ctx.provide('sessions', { async flush() {} })
  ctx.provide('sessionProjections', { register() { return { stateOf() { return undefined } } } })
  const live = liveConfig({
    enabled: true, maxOutputTokens: 8192, summaryBudgetMode: 'auto', compressionLevel: 'balanced',
    maxRepairAttempts: 1, timeoutMs: 5000,
  })
  const engine = new ReshapeContextEngine(ctx, live.config)
  const agent = { session, options: { provider: 'engine-provider', model: 'engine-model' } }
  await engine.onTurnStopping(agent, 1, signal())

  assert.equal(calls.length, 1)
  assert.equal(calls[0].maxTokens, 3072, 'one 8000-token final reply sits at the adaptive floor')
  assert.ok(calls[0].messages.at(-1).content[0].text.includes('本次回答摘要的详略（软目标）'))
  const compactedTrace = logs.find(line => line.includes('"outcome":"compacted"'))
  assert.ok(compactedTrace
    && compactedTrace.includes('"sourceTokensEstimated":8000')
    && compactedTrace.includes('"summaryTargetTokens":1200')
    && compactedTrace.includes('"summaryEffectiveMaxTokens":3072')
    && compactedTrace.includes('"summaryConfiguredMaxTokens":8192')
    && compactedTrace.includes('"summaryBudgetMode":"auto"')
    && compactedTrace.includes('"compressionLevel":"balanced"'), JSON.stringify(logs))
  assert.equal(session.surface.nodes.length, 3)
})

function maintenanceAgent(session) {
  return {
    session,
    options: { provider: 'engine-provider', model: 'engine-model' },
    async runMaintenance(task) {
      return await task(signal())
    },
  }
}

function eventSignature(events) {
  return events.map(event => ({ seq: event.seq, type: event.type }))
}

test('preview mode and legacy enabled:false stay inert at turn end before any LLM call', async () => {
  for (const entry of [{ config: { mode: 'preview' }, reason: 'preview_only' }, { config: { enabled: false }, reason: 'disabled' }]) {
    const { session } = makeSession()
    addTurn(session, 1)
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const calls = []
    const { engine, logs } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('must not apply')), {
      config: entry.config,
    })
    const before = eventSignature(await session.readEvents())
    await engine.onTurnStopping({ session, options: {} }, 1, signal())
    assert.equal(calls.length, 0, `${entry.reason} must not call the summarizer at turn end`)
    assert.deepEqual(eventSignature(await session.readEvents()), before)
    assert.ok(logs.some(line => line.includes('"trigger":"turn-stopping"')
      && line.includes(`"reason":"${entry.reason}"`)))
  }
})

test('explicit manual mode drafts at turn end without applying; legacy compactNow still commits only when called', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const calls = []
  const { engine, logs } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('manual mode applied')), {
    config: { mode: 'manual' },
  })
  const agent = maintenanceAgent(session)
  await engine.onTurnStopping(agent, 1, signal())
  assert.equal(calls.length, 1)
  assert.equal(session.surface.nodes.length, 3, 'the manual draft must not replace the surface')
  assert.equal((await session.readEvents()).some(event => event.type === 'compaction/start'), false)
  const result = await engine.compactNow(agent, new AbortController().signal)
  assert.ok(result)
  assert.equal(calls.length, 2)
  assert.equal(session.surface.nodes.length, 3)
  assert.ok(logs.some(line => line.includes('"trigger":"manual"') && line.includes('"outcome":"compacted"')))
})

test('preview mode previews without appending any event and blocks /compact from committing it', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const calls = []
  const { engine, logs } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('preview only goal')), {
    config: { mode: 'preview' },
  })
  const agent = maintenanceAgent(session)
  const beforeEvents = eventSignature(await session.readEvents())
  const beforeNodes = [...session.surface.nodes]
  const outcome = await engine.previewNow(agent, new AbortController().signal)
  assert.equal(outcome.kind, 'previewed')
  assert.match(outcome.summaryText, /preview only goal/)
  assert.match(outcome.checkpointText, /preview only goal/)
  assert.match(outcome.checkpointText, /<compacted-summary>/)
  assert.ok(outcome.shadowedNodes >= 1)
  assert.ok(outcome.shadowedTokens > outcome.framedSummaryTokens)
  assert.equal(calls.length, 1)
  assert.deepEqual(eventSignature(await session.readEvents()), beforeEvents,
    'dry-run must not append lifecycle, summary, command or replacement events')
  assert.deepEqual(session.surface.nodes, beforeNodes)
  assert.ok(logs.some(line => line.includes('"trigger":"preview"') && line.includes('"outcome":"previewed"')))

  const refused = await engine.compactNow(agent, new AbortController().signal)
  assert.equal(refused, null)
  assert.equal(calls.length, 1, '/compact in preview mode must not make another summary or commit')
  assert.deepEqual(eventSignature(await session.readEvents()), beforeEvents)
  assert.ok(logs.some(line => line.includes('"trigger":"manual"') && line.includes('"reason":"preview_only"')))
})

test('previewNow is refused outside preview mode and a failed preview leaves the surface unchanged', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const calls = []
  const { engine } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('must not run')), {
    config: { mode: 'manual' },
  })
  const agent = maintenanceAgent(session)
  const before = eventSignature(await session.readEvents())
  assert.deepEqual(await engine.previewNow(agent, new AbortController().signal), {
    kind: 'skipped', reason: 'preview_mode_required',
  })
  assert.equal(calls.length, 0)

  const failing = makeEngine([], () => new Error('preview provider unavailable'), {
    config: { mode: 'preview' },
  }).engine
  await assert.rejects(failing.previewNow(agent, new AbortController().signal), /preview provider unavailable|summary/i)
  assert.deepEqual(eventSignature(await session.readEvents()), before)
  assert.deepEqual(session.surface.nodes.length, 3)
})

test('the primary engine registers preview plus three review commands once and preview remains read-only', async () => {
  const { session } = makeSession()
  addTurn(session, 1)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const calls = []
  const registered = []
  let disposed = 0
  const commands = {
    register(definition) {
      registered.push(definition)
      return () => { disposed += 1 }
    },
  }
  const { ctx, engine } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('command preview only')), {
    config: { mode: 'preview' },
    commands,
  })
  assert.deepEqual(registered.map(entry => entry.name), ['reshape-preview', 'reshape-adopt', 'reshape-retry', 'reshape-discard'])
  const previewCommand = registered.find(entry => entry.name === 'reshape-preview')
  assert.match(previewCommand.description, /without changing/i)
  assert.ok(disposed === 0)
  // A preset-level engine in an isolated compaction scope still shares the
  // host control: it must not register a duplicate command or projection.
  const childCtx = ctx.isolate(['compaction'])
  new ReshapeContextEngine(childCtx, { summarizationProvider: 'engine-provider', summarizationModel: 'engine-model' })
  assert.equal(registered.length, 4)

  const before = eventSignature(await session.readEvents())
  const agent = maintenanceAgent(session)
  const result = await previewCommand.handler({ agent, signal: new AbortController().signal, rawInput: '' })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /## 重塑上下文预览（未应用）/)
  assert.match(result.text, /command preview only/)
  assert.match(result.text, /没有改动当前模型上下文，也没有提交检查点/)
  assert.match(result.text, /命令和上面的候选文本记入会话日志/)
  assert.equal(calls.length, 1)
  assert.deepEqual(eventSignature(await session.readEvents()), before)
  assert.ok(engine)
})

const SETTLED_HEADER = 'Background subagent worker finished and will do no further work unless you send it more.'

function subagentNotice(senderSessionId, closingText) {
  return createUserMessage({
    content: [
      { type: 'text', text: SETTLED_HEADER },
      { type: 'text', text: 'Its closing message:' },
      { type: 'text', text: closingText },
      { type: 'text', text: 'Structured result: {"ok":true,"files":2}' },
      { type: 'text', text: 'The user stopped this subagent.' },
    ],
    source: {
      kind: 'subagent-settled',
      form: 'notice',
      summary: SETTLED_HEADER,
      stopReason: 'aborted',
      senderSessionId,
    },
  })
}

test('a child reply summary rewrites only the subagent-settled closing text at the parent pre-step', async () => {
  const { session: child } = makeSession('engine-child-handoff-ok')
  addTurn(child, 1)
  const original = assistantReply(1)
  const calls = []
  const { ctx, engine } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('short reply')))
  const childAgent = {
    session: child,
    options: { provider: 'engine-provider', model: 'engine-model' },
  }
  await engine.onTurnStopping(childAgent, 1, signal())
  assert.equal(calls.length, 1)
  const record = lookupReplySummary(String(child.id))
  assert.ok(record)
  assert.equal(record.summary, 'short reply')
  assert.equal(record.length, original.length)

  const { session: parent } = makeSession('engine-parent-handoff-ok')
  const notice = subagentNotice(String(child.id), original)
  const originalNotice = structuredClone(notice)
  const parentAgent = {
    session: parent,
    options: { provider: 'engine-provider', model: 'engine-model' },
  }
  const payload = {
    agent: parentAgent,
    messages: [notice],
    turn: 1,
    step: 1,
    signal: signal(),
    modelSelection: { provider: 'engine-provider', model: 'engine-model' },
  }
  const decision = await ctx.waterfall('agent/pre-step', payload, async () => ({
    kind: 'enter',
    messages: [notice],
  }))
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 1)
  const delivered = decision.messages[0]
  assert.notEqual(delivered, notice)
  assert.equal(delivered.id, notice.id)
  assert.equal(delivered.source, notice.source)
  assert.equal(delivered.role, 'user')
  assert.equal(delivered.content[0], notice.content[0], 'the header block stays untouched')
  assert.equal(delivered.content[1], notice.content[1], 'the closing label stays untouched')
  assert.deepEqual(delivered.content[2], { type: 'text', text: 'short reply' })
  assert.equal(delivered.content[3], notice.content[3], 'structured result stays untouched')
  assert.equal(delivered.content[4], notice.content[4], 'diagnostic stays untouched')
  assert.deepEqual(notice, originalNotice, 'the original notice must not be mutated')
  assert.equal(calls.length, 1, 'the parent pre-step reuses the child summary without another model call')

  const stale = subagentNotice(String(child.id), original + ' (edited after the child finished)')
  const mismatch = await ctx.waterfall('agent/pre-step', { ...payload, messages: [stale], signal: signal() },
    async () => ({ kind: 'enter', messages: [stale] }))
  assert.equal(mismatch.messages[0], stale, 'a changed closing text must keep the original')
  assert.equal(calls.length, 1)
  forgetReplySummary(String(child.id))
})

test('the parent pre-step keeps the original closing text when the child reply summary failed', async () => {
  const { session: child } = makeSession('engine-child-handoff-failed')
  addTurn(child, 1)
  const calls = []
  const { ctx, engine } = makeEngine(calls, () => new Error('reply summary unavailable for test'))
  const childAgent = {
    session: child,
    options: { provider: 'engine-provider', model: 'engine-model' },
  }
  await engine.onTurnStopping(childAgent, 1, signal())
  assert.equal(calls.length, 1, 'a failed reply summary has no checkpoint fallback')
  assert.equal(lookupReplySummary(String(child.id)), undefined)

  const { session: parent } = makeSession('engine-parent-handoff-failed')
  const notice = subagentNotice(String(child.id), assistantReply(1))
  const before = structuredClone(notice)
  const returned = await ctx.waterfall('agent/pre-step', {
    agent: { session: parent, options: { provider: 'engine-provider', model: 'engine-model' } },
    messages: [notice],
    turn: 1,
    step: 1,
    signal: signal(),
    modelSelection: { provider: 'engine-provider', model: 'engine-model' },
  }, async () => ({ kind: 'enter', messages: [notice] }))
  assert.equal(returned.messages[0], notice, 'without a committed child summary the notice is passed through')
  assert.deepEqual(returned.messages[0], before)
})

test('parent turn-stopping compacts only its final assistant reply and leaves the settled notice untouched', async () => {
  const { session: parent } = makeSession('engine-parent-notice')
  parent.append('turn/start', { turn: 1 })
  const noticeEvent = parent.append('user/message',
    subagentNotice('engine-child-notice', assistantReply(1)), { surfaceOp: 'append' })
  parent.append('step/start', { turn: 1, step: 1 })
  const assistantEvent = parent.append('assistant/message', {
    turn: 1,
    step: 1,
    message: createAssistantMessage({
      content: [{ type: 'text', text: assistantReply(1) }],
      source: { provider: 'engine-provider', model: 'engine-model' },
    }),
    stream: [],
  }, { surfaceOp: 'append' })
  parent.append('step/end', { turn: 1, step: 1 })
  const noticeSnapshot = JSON.stringify(parent.eventAt(noticeEvent.seq))
  const calls = []
  const { engine, logs } = makeEngine(calls, () => JSON.stringify(makeCheckpoint('parent final summary')))

  await engine.onTurnStopping({
    session: parent,
    options: { provider: 'engine-provider', model: 'engine-model' },
  }, 1, signal())

  assert.equal(calls.length, 1)
  assert.equal(parent.surface.nodes.length, 3, 'system head, user notice and one reply checkpoint remain')
  assert.equal(parent.surface.nodes[1], noticeEvent.seq, 'the subagent-settled user notice is never replaced')
  assert.equal(JSON.stringify(parent.eventAt(noticeEvent.seq)), noticeSnapshot)
  const checkpoint = parent.eventAt(parent.surface.nodes[2])
  assert.equal(checkpoint.surfaceOp.op, 'replace')
  assert.equal(checkpoint.surfaceOp.startSeq, assistantEvent.seq)
  assert.equal(checkpoint.surfaceOp.endSeq, assistantEvent.seq)
  assert.ok(!checkpoint.sourceEventSeqs.includes(noticeEvent.seq))
  assert.equal(JSON.stringify(calls[0].messages).includes('Its closing message:'), false,
    'the parent summary request never sends the user notice')
  assert.ok(logs.some(line => line.includes('"reason":"ok"') && line.includes('"trigger":"turn-stopping"')))
})

test('a short final reply is skipped without a model call on every normal reply path', async () => {
  const short = 'Short answer.'
  assert.equal(isReplySummaryTooShort(short), true)
  assert.equal(isReplySummaryTooShort('x'.repeat(159)), true)
  assert.equal(isReplySummaryTooShort('x'.repeat(160)), false)
  assert.equal(isReplySummaryTooShort('  ' + 'x'.repeat(160) + '  '), false)

  const { session: auto } = makeSession('engine-short-auto')
  addTurn(auto, 1, short)
  const autoBefore = [...auto.surface.nodes]
  const autoCalls = []
  const autoEngine = makeEngine(autoCalls, () => JSON.stringify(makeCheckpoint('must not run')))
  await autoEngine.engine.onTurnStopping({
    session: auto,
    options: { provider: 'engine-provider', model: 'engine-model' },
  }, 1, signal())
  assert.equal(autoCalls.length, 0)
  assert.deepEqual(auto.surface.nodes, autoBefore)
  assert.ok(autoEngine.logs.some(line => line.includes('"reason":"reply_too_short"')))

  const { session: manual } = makeSession('engine-short-manual')
  addTurn(manual, 1, short)
  const manualCalls = []
  const manualEngine = makeEngine(manualCalls, () => JSON.stringify(makeCheckpoint('must not run')), {
    config: { mode: 'manual' },
  })
  await manualEngine.engine.onTurnStopping(maintenanceAgent(manual), 1, signal())
  assert.equal(manualCalls.length, 0)
  assert.ok(manualEngine.logs.some(line => line.includes('"reason":"reply_too_short"')
    && line.includes('"trigger":"manual"')))

  const { session: compact } = makeSession('engine-short-compact')
  addTurn(compact, 1, short)
  const compactCalls = []
  const compactEngine = makeEngine(compactCalls, () => JSON.stringify(makeCheckpoint('must not run')))
  assert.equal(await compactEngine.engine.compactNow(maintenanceAgent(compact), signal()), null)
  assert.equal(compactCalls.length, 0)
  assert.ok(compactEngine.logs.some(line => line.includes('"reason":"reply_too_short"')
    && line.includes('"trigger":"manual"')))

  const { session: preview } = makeSession('engine-short-preview')
  addTurn(preview, 1, short)
  const previewCalls = []
  const previewEngine = makeEngine(previewCalls, () => JSON.stringify(makeCheckpoint('must not run')), {
    config: { mode: 'preview' },
  })
  assert.deepEqual(await previewEngine.engine.previewNow(maintenanceAgent(preview), signal()), {
    kind: 'skipped',
    reason: 'reply_too_short',
  })
  assert.equal(previewCalls.length, 0)
  assert.ok(previewEngine.logs.some(line => line.includes('"reason":"reply_too_short"')
    && line.includes('"trigger":"preview"')))
})
