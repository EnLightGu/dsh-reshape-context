import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import { Session } from '@deepseek-ai/dsh-session-store'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { SessionId, checkSessionLog } from '@deepseek-ai/dsh-session'
import { createAssistantMessage, createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm'

import { ReshapeContextEngine } from '../lib/engine.js'
import {
  RESHAPE_SIDEBAR_RECORD,
  applySidebarEvent,
  deriveSidebarState,
  initialSidebarState,
  reshapeSidebarProjection,
  sidebarWireView,
} from '../lib/sidebar.js'

let sessionCounter = 0
function makeCheckpoint(goal) {
  return { version: 1, summary: goal }
}
function chunksFor(text) {
  return [
    { type: 'text-delta', index: 0, text },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}
function makeSession() {
  const sessionId = SessionId('sidebar-review-' + String(++sessionCounter))
  const log = checkSessionLog(sessionId, undefined, undefined, undefined, 'snapshot')
  const data = new ArraySessionData(log, {
    getState() { return undefined },
    getStates() { return { entries: {} } },
  })
  const session = Session.fromData(data, { mode: 'create' })
  session.toolHistory = () => ({ tools: [], updates: [] })
  session.append('system/message', {
    turn: 0, step: 0, message: createSystemMessage('Sidebar review test system prompt.'),
  }, { surfaceOp: 'append' })
  return session
}
function addTurn(session, turn) {
  session.append('turn/start', { turn })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: `user turn ${turn}` }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn, step: 1 })
  session.append('assistant/message', {
    turn, step: 1,
    message: createAssistantMessage({
      content: [{ type: 'text', text: `assistant turn ${turn}: the final answer reports the concrete result, `
        + 'file path, command, and remaining limitation in enough detail to make a normal reply summary worthwhile. '
        + 'It repeats the verified outcome for the user and keeps the original question out of scope.' }],
      source: { provider: 'engine-provider', model: 'engine-model' },
    }),
    stream: [],
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 })
}
function makeEngine(calls, responseFor, options = {}) {
  const ctx = new Context()
  if (options.costs) ctx.logger.info = line => {
    if (line.startsWith('reshape-cost ')) options.costs.push(JSON.parse(line.slice('reshape-cost '.length)))
  }
  ctx.provide('tokenMeter', {
    measure(session) {
      return { nodes: session.surface.nodes.map(seq => ({ seq, tokens: 100, heuristicTokens: 100 })) }
    },
    estimateMessage() { return 10 },
  })
  ctx.provide('llm', {
    async *stream(streamOptions) {
      calls.push(streamOptions)
      const value = responseFor(streamOptions, calls.length - 1)
      if (value instanceof Error) throw value
      for (const chunk of chunksFor(value)) yield chunk
    },
  })
  ctx.provide('sessions', { async flush() {} })
  ctx.provide('sessionProjections', { register() { return { dispose() {} } } })
  if (options.commands !== undefined) ctx.provide('commands', options.commands)
  const engine = new ReshapeContextEngine(ctx, {
    mode: options.mode ?? 'manual',
    summarizationProvider: 'engine-provider',
    summarizationModel: 'engine-model',
    timeoutMs: 5000,
  })
  return engine
}
function maintenanceAgent(session) {
  return {
    session,
    options: { provider: 'engine-provider', model: 'engine-model' },
    async runMaintenance(task) { return await task(new AbortController().signal) },
  }
}
async function wire(session) {
  return sidebarWireView(deriveSidebarState(await session.readEvents()))
}
test('sidebar projection folds running → ready and the wire view never leaks internal candidate payload', async () => {
  const session = makeSession()
  addTurn(session, 1)
  const calls = []
  const engine = makeEngine(calls, () => JSON.stringify(makeCheckpoint('sidebar visible candidate')))
  await engine.onTurnStopping(maintenanceAgent(session), 1, new AbortController().signal)
  const state = deriveSidebarState(await session.readEvents())
  assert.equal(state.version, 1)
  assert.equal(state.pending.summaryText.includes('sidebar visible candidate'), true)
  assert.ok(state.pending.candidate.summary.length > 0)
  assert.equal(state.activities[0].state, 'ready')
  assert.equal(state.activities[0].mode, 'manual')
  assert.equal(state.activities[0].turn, 1)
  const view = sidebarWireView(state)
  assert.equal('candidate' in view.pending, false)
  assert.equal('checkpointMessage' in view.pending, false)
  assert.equal('rawOutput' in view.pending, false)
  assert.equal(JSON.stringify(view).includes('rawOutput'), false)
  assert.equal(JSON.stringify(view).includes('hidden reasoning'), false)
  const roundTrip = reshapeSidebarProjection.wire.viewSchema.parse(view)
  assert.deepEqual(roundTrip, view)
  assert.equal(reshapeSidebarProjection.stateVersion, 1)
  assert.equal(reshapeSidebarProjection.wire.summary, false)
})

test('explicit manual turn-end stages a pending draft without appending compaction or replacing context', async () => {
  const session = makeSession()
  addTurn(session, 1)
  const beforeNodes = [...session.surface.nodes]
  const calls = []
  const engine = makeEngine(calls, () => JSON.stringify(makeCheckpoint('review me before adopting')))
  await engine.onTurnStopping(maintenanceAgent(session), 1, new AbortController().signal)
  assert.equal(calls.length, 1)
  const events = await session.readEvents()
  assert.equal(events.some(event => String(event.type).startsWith('compaction/')), false)
  assert.deepEqual(session.surface.nodes, beforeNodes)
  const sidebar = await wire(session)
  assert.match(sidebar.pending.summaryText, /review me before adopting/)
  assert.equal(sidebar.activities[0].state, 'ready')
  assert.equal(sidebar.pending.shadowedTokens, 100, 'the draft shadows only the final assistant reply')
  assert.ok(sidebar.pending.framedSummaryTokens < sidebar.pending.shadowedTokens)
  const records = events.filter(event => event.type === RESHAPE_SIDEBAR_RECORD)
  assert.deepEqual(records.map(event => event.data.state), ['running', 'ready'])
  assert.ok(records.every(event => event.ignorable === true))
})

test('manual review commands are registered on the primary engine beside the existing preview command', async () => {
  const session = makeSession()
  addTurn(session, 1)
  const calls = []
  const commands = {
    register() { registered.push(arguments[0]); return () => {} },
  }
  const registered = []
  const engine = makeEngine(calls, () => JSON.stringify(makeCheckpoint('registered commands')), { commands })
  assert.deepEqual(registered.map(item => item.name), ['reshape-preview', 'reshape-adopt', 'reshape-retry', 'reshape-discard'])
  assert.ok(engine)
})

test('Adopt commits the exact reviewed draft with no second LLM call and clears the pending decision', async () => {
  const session = makeSession()
  addTurn(session, 1)
  const calls = []
  const registered = []
  const commands = { register(definition) { registered.push(definition); return () => {} } }
  const costs = []
  const engine = makeEngine(calls, () => JSON.stringify(makeCheckpoint('exact reviewed draft')), { commands, costs })
  const agent = maintenanceAgent(session)
  const signal = new AbortController().signal
  await engine.onTurnStopping(agent, 1, signal)
  const draft = (await wire(session)).pending
  assert.equal(calls.length, 1)
  assert.deepEqual(costs.map(c => c.stage), ['summary'])
  const adopt = registered.find(item => item.name === 'reshape-adopt')
  const result = await adopt.handler({ agent, commandId: 'adopt-test-command', signal, rawInput: '' })
  assert.equal(result.kind, 'success')
  assert.equal(calls.length, 1, 'adoption must not re-summarize the reviewed text')
  assert.deepEqual(costs.map(c => c.stage), ['summary', 'committed'])
  assert.equal(costs[0].attemptId, costs[1].attemptId)
  assert.equal(costs[1].before - costs[1].after, 90)
  const events = await session.readEvents()
  const summaryEvent = events.find(event => event.type === 'compaction/summary')
  assert.equal(summaryEvent.data.provider, 'engine-provider')
  assert.equal(summaryEvent.data.model, 'engine-model')
  assert.equal(summaryEvent.data.summary.map(block => block.text).join(''), draft.summaryText)
  const checkpoint = session.deriveEventMessage(events.find(event => event.type === 'user/message' && event.surfaceOp && event.surfaceOp.op === 'replace'))
  assert.ok(checkpoint.content.map(block => block.text || '').join('').includes('exact reviewed draft'))
  assert.equal(session.surface.nodes.length, 3)
  const current = (await wire(session)).activities[0]
  assert.equal(current.state, 'adopted')
  assert.equal(current.mode, 'manual')
  assert.equal((await wire(session)).pending, null)
})

test('Retry generates a replacement for the latest turn; old draft is superseded and never applied', async () => {
  const session = makeSession()
  addTurn(session, 1)
  const calls = []
  const registered = []
  const commands = { register(definition) { registered.push(definition); return () => {} } }
  let index = 0
  const engine = makeEngine(calls, () => JSON.stringify(makeCheckpoint(index++ === 0 ? 'first draft' : 'second fresh draft')), { commands })
  const agent = maintenanceAgent(session)
  const signal = new AbortController().signal
  await engine.onTurnStopping(agent, 1, signal)
  const first = await wire(session)
  assert.match(first.pending.summaryText, /first draft/)
  const beforeNodes = [...session.surface.nodes]
  const retry = registered.find(item => item.name === 'reshape-retry')
  const result = await retry.handler({ agent, signal, rawInput: '' })
  assert.equal(result.kind, 'success')
  assert.equal(calls.length, 2)
  assert.deepEqual(session.surface.nodes, beforeNodes)
  const second = await wire(session)
  assert.match(second.pending.summaryText, /second fresh draft/)
  assert.equal(second.pending.attemptId === first.pending.attemptId, false)
  const old = second.activities.find(item => item.id === first.pending.attemptId)
  assert.equal(old.state, 'superseded')
  assert.equal(old.reason, 'retry')
  assert.equal((await session.readEvents()).some(event => event.type === 'compaction/start'), false)
})

test('Discard invalidates the draft without context changes, compaction events or an LLM call', async () => {
  const session = makeSession()
  addTurn(session, 1)
  const calls = []
  const registered = []
  const commands = { register(definition) { registered.push(definition); return () => {} } }
  const engine = makeEngine(calls, () => JSON.stringify(makeCheckpoint('throw this draft away')), { commands })
  const agent = maintenanceAgent(session)
  const signal = new AbortController().signal
  await engine.onTurnStopping(agent, 1, signal)
  const beforeNodes = [...session.surface.nodes]
  const discard = registered.find(item => item.name === 'reshape-discard')
  const result = await discard.handler({ agent, signal, rawInput: '' })
  assert.equal(result.kind, 'success')
  assert.equal(calls.length, 1)
  assert.deepEqual(session.surface.nodes, beforeNodes)
  const events = await session.readEvents()
  assert.equal(events.some(event => String(event.type).startsWith('compaction/')), false)
  const sidebar = await wire(session)
  assert.equal(sidebar.pending, null)
  assert.equal(sidebar.activities[0].state, 'discarded')
  assert.equal(sidebar.activities[0].reason, 'user_discarded')
  const refused = await registered.find(item => item.name === 'reshape-adopt').handler({ agent, commandId: 'after-discard', signal, rawInput: '' })
  assert.equal(refused.kind, 'error')
  assert.equal(calls.length, 1)
})

test('a new turn expires an unresolved draft and Adopt refuses it without changing the new turn', async () => {
  const session = makeSession()
  addTurn(session, 1)
  const calls = []
  const registered = []
  const commands = { register(definition) { registered.push(definition); return () => {} } }
  const engine = makeEngine(calls, () => JSON.stringify(makeCheckpoint('stale after next turn')), { commands })
  const agent = maintenanceAgent(session)
  const signal = new AbortController().signal
  await engine.onTurnStopping(agent, 1, signal)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  addTurn(session, 2)
  const before = [...session.surface.nodes]
  const eventsBefore = (await session.readEvents()).length
  const expired = await wire(session)
  assert.equal(expired.pending, null)
  assert.equal(expired.activities[0].state, 'stale')
  assert.equal(expired.activities[0].reason, 'new_turn')
  const result = await registered.find(item => item.name === 'reshape-adopt').handler({ agent, commandId: 'stale-adopt', signal, rawInput: '' })
  assert.equal(result.kind, 'error')
  assert.equal(calls.length, 1)
  assert.deepEqual(session.surface.nodes, before)
  assert.equal((await session.readEvents()).length, eventsBefore)
})

test('automatic turn-end records progress and applied counts while a failed manual attempt exposes no pending draft', async () => {
  const autoSession = makeSession()
  addTurn(autoSession, 1)
  const autoCalls = []
  const autoEngine = makeEngine(autoCalls, () => JSON.stringify(makeCheckpoint('auto recorded')), { mode: 'auto' })
  await autoEngine.onTurnStopping(maintenanceAgent(autoSession), 1, new AbortController().signal)
  const auto = await wire(autoSession)
  assert.equal(autoCalls.length, 1)
  assert.equal(auto.pending, null)
  assert.equal(auto.activities[0].state, 'applied')
  assert.equal(auto.activities[0].mode, 'auto')
  assert.equal(auto.activities[0].surfaceTokensBefore, 300)
  assert.equal(auto.activities[0].surfaceTokensAfter, 300)
  assert.ok(auto.activities[0].summaryChars > 0)

  const failSession = makeSession()
  addTurn(failSession, 1)
  const failCalls = []
  const failEngine = makeEngine(failCalls, () => new Error('provider unavailable'))
  await failEngine.onTurnStopping(maintenanceAgent(failSession), 1, new AbortController().signal)
  const failed = await wire(failSession)
  assert.equal(failed.pending, null)
  assert.equal(failed.activities[0].state, 'failed')
  assert.equal(failed.activities[0].mode, 'manual')
  assert.equal(failed.activities[0].reason, 'failed')
  assert.equal((await failSession.readEvents()).some(event => String(event.type).startsWith('compaction/')), false)
})

test('the sidebar history is bounded and malformed plugin records are ignored without breaking the fold', async () => {
  const session = makeSession()
  for (let turn = 1; turn <= 20; turn += 1) {
    const engine = makeEngine([], () => JSON.stringify(makeCheckpoint('turn ' + String(turn))))
    addTurn(session, turn)
    // Each attempt starts from the same existing event log; the turn remains
    // uncompressed because manual review only appends ignorable records.
    await engine.onTurnStopping(maintenanceAgent(session), turn, new AbortController().signal)
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  const state = deriveSidebarState(await session.readEvents())
  assert.equal(state.activities.length, 16)
  assert.equal(state.activities[0].turn, 20)
  assert.notEqual(state.pending, null)
  const bogus = { type: RESHAPE_SIDEBAR_RECORD, seq: 99999, time: 0, ignorable: true, data: { version: 1, kind: 'attempt', state: 'ready', mode: 'manual', turn: 99, attemptId: 'bad', candidate: { summary: 'tiny' } } }
  assert.equal(applySidebarEvent(state, bogus), state)
  assert.equal(initialSidebarState().pending, null)
})
