import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Session } from '@deepseek-ai/dsh-session-store'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { SessionId, checkSessionLog } from '@deepseek-ai/dsh-session'
import {
  createAssistantMessage,
  createSystemMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'

import { resolveConfig } from '../lib/config.js'
import {
  checkTurnRange,
  isCompactedCheckpointRange,
  selectCurrentReplyRange,
  selectLatestReplyRange,
} from '../lib/selection.js'
import { compactSurfaceRegion } from '../lib/vendor/dsh-compaction-basic/region.js'

function makeSession(id = 'selection-test') {
  const sessionId = SessionId(id)
  const log = checkSessionLog(sessionId, undefined, undefined, undefined, 'snapshot')
  const fakeDataService = {
    getState() { return undefined },
    getStates() { return { entries: {} } },
  }
  const data = new ArraySessionData(log, fakeDataService)
  return Session.fromData(data, { mode: 'create' })
}

function user(text) {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  })
}

function assistant(text) {
  return createAssistantMessage({
    content: [{ type: 'text', text }],
    source: { provider: 'probe', model: 'fake' },
  })
}

function fixture() {
  const session = makeSession()
  const sys = session.append('system/message', {
    turn: 0,
    step: 0,
    message: createSystemMessage('Selection test system prompt.'),
  }, { surfaceOp: 'append' })

  async function makeTurn(turn) {
    session.append('turn/start', { turn })
    const userEvent = session.append('user/message', user(`user ${turn}`), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    const assistantEvent = session.append('assistant/message', {
      turn,
      step: 1,
      message: assistant(`assistant ${turn}`),
      stream: [],
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    return { turn, userSeq: userEvent.seq, answerSeq: assistantEvent.seq }
  }

  return { session, sys, makeTurn }
}

const meter = {
  measure(session) {
    return {
      nodes: session.surface.nodes.map(seq => ({ seq, tokens: 100, heuristicTokens: 100 })),
    }
  },
  estimateMessage() { return 10 },
}

const deps = {
  meter,
  async summarize() {
    return {
      summary: [{ type: 'text', text: 'checkpoint only for this turn' }],
      provider: 'probe',
      model: 'fake',
    }
  },
  recover() { return false },
}

test('resolveConfig: defaults, explicit pair and strict bool flag', () => {
  assert.deepEqual(resolveConfig(), {
    mode: 'auto',
    enabled: true,
    maxOutputTokens: 8192,
    summaryBudgetMode: 'auto',
    compressionLevel: 'balanced',
    structuredPromptExtra: '',
    repairPromptExtra: '',
    fallbackPromptExtra: '',
    maxRepairAttempts: 1,
    timeoutMs: 60_000,
    maxStagedCalls: 16,
    summarizationProvider: '',
    summarizationModel: '',
  })
  assert.equal(resolveConfig({ auto: false }).enabled, true)
  assert.equal(Object.hasOwn(resolveConfig(), 'autoSafety'), false)
  assert.equal(Object.hasOwn(resolveConfig(), 'pressureThresholdRatio'), false)
  assert.throws(() => resolveConfig({ auto: true }), /inherited Basic auto/)
  assert.throws(
    () => resolveConfig({ summarizationProvider: 'p', summarizationModel: '' }),
    /set together/,
  )
  assert.throws(() => resolveConfig({ maxOutputTokens: 255 }), /integer/)
  assert.throws(() => resolveConfig({ maxRepairAttempts: 2 }), /integer/)
  assert.throws(() => resolveConfig({ timeoutMs: 999 }), /integer/)
  assert.throws(() => resolveConfig({ maxStagedCalls: 0 }), /integer/)
  assert.throws(() => resolveConfig({ maxStagedCalls: 65 }), /integer/)
  assert.throws(() => resolveConfig({ summaryBudgetMode: 'sometimes' }), /summaryBudgetMode/)
  assert.throws(() => resolveConfig({ compressionLevel: 'ultra' }), /compressionLevel/)
  assert.equal(
    resolveConfig({ summarizationProvider: 'p', summarizationModel: 'm' }).summarizationModel,
    'm',
  )
})

test('selectCurrentReplyRange: answer unit is the current turn only, never the initial system node', async () => {
  const { session, sys, makeTurn } = fixture()
  const unresolved = selectCurrentReplyRange(session, await session.readEvents(), 1)
  assert.equal(unresolved, null, 'no turn/start means no automatic scope')

  const t1 = await makeTurn(1)
  const events = await session.readEvents()
  const range = selectCurrentReplyRange(session, events, 1)
  assert.ok(range)
  assert.equal(range.turn, 1)
  assert.equal(range.start, t1.answerSeq)
  assert.equal(range.end, t1.answerSeq)
  assert.deepEqual(range.shadowedSeqs, [t1.answerSeq])
  assert.equal(range.startIdx, 2)
  assert.equal(range.endIdx, 2)
  assert.ok(!range.shadowedSeqs.includes(sys.seq))
  assert.ok(!range.shadowedSeqs.includes(t1.userSeq), 'the user message is never compressed')
  assert.equal(checkTurnRange(session, range), null)
  assert.deepEqual(selectLatestReplyRange(session, events), range)
})

test('first turn: a system head appended after turn/start is still protected', async () => {
  // This is the real DSH order: turn/start and step/start come first, then the
  // system prompt is appended as surface node 0 inside the open first turn.
  const session = makeSession('selection-real-order-test')
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  const sys = session.append('system/message', {
    turn: 1,
    step: 1,
    message: createSystemMessage('Real-order system prompt.'),
  }, { surfaceOp: 'append' })
  const userEvent = session.append('user/message', user('current turn user'), { surfaceOp: 'append' })
  const answerEvent = session.append('assistant/message', {
    turn: 1,
    step: 1,
    message: assistant('current turn answer'),
    stream: [],
  }, { surfaceOp: 'append' })

  const events = await session.readEvents()
  const range = selectCurrentReplyRange(session, events, 1)
  assert.ok(range)
  assert.equal(range.startIdx, 2)
  assert.equal(range.start, answerEvent.seq)
  assert.equal(range.end, answerEvent.seq)
  assert.deepEqual(range.shadowedSeqs, [answerEvent.seq])
  assert.ok(!range.shadowedSeqs.includes(sys.seq))
  assert.ok(!range.shadowedSeqs.includes(userEvent.seq))
  assert.equal(checkTurnRange(session, range), null)

  const latest = selectLatestReplyRange(session, events)
  assert.deepEqual(latest, range)
})

test('selection is authoritative only for the current surface suffix', async () => {
  const { session, sys, makeTurn } = fixture()
  const t1 = await makeTurn(1)
  const events = await session.readEvents()
  const range = selectCurrentReplyRange(session, events, 1)
  assert.ok(range)

  // A copied range that reaches the initial system node is rejected first.
  const nodes = [...session.surface.nodes]
  const all = {
    ...range,
    start: nodes[0],
    startIdx: 0,
    end: nodes[nodes.length - 1],
    endIdx: nodes.length - 1,
    shadowedSeqs: nodes,
  }
  assert.equal(checkTurnRange(session, all), 'system_head_protected')

  // Adding another surface node outside the old selected end makes it no longer a suffix.
  session.append('user/message', user('another user event'), { surfaceOp: 'append' })
  assert.equal(checkTurnRange(session, range), 'not_current_surface_suffix')
  assert.equal(t1.turn, 1)
  assert.equal(sys.seq, 0)
})

test('a prior turn checkpoint survives but is not part of the next answer unit', async () => {
  const { session, sys, makeTurn } = fixture()
  const agent = { session }
  const t1 = await makeTurn(1)
  const e1 = await session.readEvents()
  const r1 = selectCurrentReplyRange(session, e1, 1)
  assert.ok(r1)
  const result1 = await compactSurfaceRegion(
    deps, session, r1.start, r1.end, agent,
    { owner: 'current-turn', stability: 'whole-surface' },
  )
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const after1 = [...session.surface.nodes]
  assert.equal(after1.length, 3)
  assert.deepEqual(after1.slice(0, 2), [sys.seq, t1.userSeq])
  const cp1 = after1[2]
  assert.deepEqual(result1.shadowedSeqs, [t1.answerSeq])

  const eventsAfter1 = await session.readEvents()
  const compacted = selectLatestReplyRange(session, eventsAfter1)
  assert.ok(compacted)
  assert.equal(isCompactedCheckpointRange(eventsAfter1, compacted), true)

  const t2 = await makeTurn(2)
  const events2 = await session.readEvents()
  const r2 = selectCurrentReplyRange(session, events2, 2)
  assert.ok(r2)
  assert.deepEqual(session.surface.nodes, [sys.seq, t1.userSeq, cp1, t2.userSeq, t2.answerSeq])
  assert.equal(r2.startIdx, 4)
  assert.deepEqual(r2.shadowedSeqs, [t2.answerSeq])
  assert.ok(!r2.shadowedSeqs.includes(cp1))
  assert.equal(isCompactedCheckpointRange(events2, r2), false)
  assert.equal(checkTurnRange(session, r2), null)
})

test('a replaced system head on a resumed turn does not pull the prior checkpoint into the new answer unit', async () => {
  const { session, sys, makeTurn } = fixture()
  const agent = { session }
  const t1 = await makeTurn(1)
  const r1 = selectCurrentReplyRange(session, await session.readEvents(), 1)
  assert.ok(r1)
  await compactSurfaceRegion(
    deps, session, r1.start, r1.end, agent,
    { owner: 'current-turn', stability: 'whole-surface' },
  )
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const checkpointSeq = session.surface.nodes[2]
  assert.ok(checkpointSeq !== undefined && checkpointSeq !== t1.answerSeq)

  session.append('turn/start', { turn: 2 })
  session.append('step/start', { turn: 2, step: 1 })
  // Real DSH rewrites the protected system head with a new seq at position 0.
  // That seq is newer than the turn boundary while the old checkpoint behind
  // it is older, so the surface is no longer globally seq-ordered.
  const newSys = session.append('system/message', {
    turn: 2,
    step: 1,
    message: createSystemMessage('Refreshed system prompt for turn 2.'),
  }, {
    surfaceOp: { op: 'replace', startSeq: sys.seq, endSeq: sys.seq },
    sourceEventSeqs: [sys.seq],
  })
  const user2 = session.append('user/message', user('user 2'), { surfaceOp: 'append' })
  const answer2 = session.append('assistant/message', {
    turn: 2,
    step: 1,
    message: assistant('assistant 2'),
    stream: [],
  }, { surfaceOp: 'append' })

  const events = await session.readEvents()
  assert.deepEqual(session.surface.nodes, [newSys.seq, t1.userSeq, checkpointSeq, user2.seq, answer2.seq])
  const r2 = selectCurrentReplyRange(session, events, 2)
  assert.ok(r2)
  assert.equal(r2.startIdx, 4)
  assert.deepEqual(r2.shadowedSeqs, [answer2.seq])
  assert.ok(!r2.shadowedSeqs.includes(checkpointSeq))
  assert.equal(checkTurnRange(session, r2), null)
  assert.deepEqual(selectLatestReplyRange(session, events), r2)
})
