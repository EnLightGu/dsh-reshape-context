import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Session } from '@deepseek-ai/dsh-session-store'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { SessionId, checkSessionLog } from '@deepseek-ai/dsh-session'
import {
  createAssistantMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'

import {
  checkTurnRange,
  isCompactedCheckpointRange,
  selectCurrentReplyRange,
  selectLatestReplyRange,
} from '../lib/selection.js'
import { compactSurfaceRegion } from '../lib/vendor/dsh-compaction-basic/region.js'

function makeSession(id = 'reply-selection-test') {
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

function assistant(content) {
  return createAssistantMessage({
    content,
    source: { provider: 'probe', model: 'fake' },
  })
}

function sessionWithSystem(id) {
  const session = makeSession(id)
  const sys = session.append('system/message', {
    turn: 0,
    step: 0,
    message: createSystemMessage('Reply selection test system prompt.'),
  }, { surfaceOp: 'append' })
  return { session, sys }
}

function appendAssistant(session, turn, content, step = 1) {
  return session.append('assistant/message', {
    turn,
    step,
    message: assistant(content),
    stream: [],
  }, { surfaceOp: 'append' })
}

function startTurn(session, turn) {
  session.append('turn/start', { turn })
  const userEvent = session.append('user/message', user(`user ${turn}`), { surfaceOp: 'append' })
  return userEvent.seq
}

/** A simple turn: user -> assistant text reply. */
function makeReplyTurn(session, turn) {
  const userSeq = startTurn(session, turn)
  session.append('step/start', { turn, step: 1 })
  const answer = appendAssistant(session, turn, [{ type: 'text', text: `answer ${turn}` }], 1)
  session.append('step/end', { turn, step: 1 })
  return { userSeq, answerSeq: answer.seq }
}

/** A multi-node turn: user -> assistant(text + tool-call) -> tool result -> assistant final text. */
function makeToolReplyTurn(session, turn) {
  const userSeq = startTurn(session, turn)
  const callId = `call-${turn}`
  session.append('step/start', { turn, step: 1 })
  const call = appendAssistant(session, turn, [
    { type: 'text', text: 'checking the file' },
    { type: 'tool-call', id: callId, name: 'read', arguments: '{}' },
  ], 1)
  session.append('tool/call', { turn, step: 1, callId, name: 'read', arguments: '{}' })
  const result = session.append('tool/result', {
    turn,
    step: 1,
    message: createToolResultMessage({
      callId,
      content: [{ type: 'text', text: 'tool output' }],
      isError: false,
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 })
  session.append('step/start', { turn, step: 2 })
  const final = appendAssistant(session, turn, [{ type: 'text', text: `final answer ${turn}` }], 2)
  session.append('step/end', { turn, step: 2 })
  return {
    userSeq,
    callSeq: call.seq,
    resultSeq: result.seq,
    finalSeq: final.seq,
  }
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
      summary: [{ type: 'text', text: 'checkpoint only for this reply selection' }],
      provider: 'probe',
      model: 'fake',
    }
  },
  recover() { return false },
}

test('selectCurrentReplyRange: a tool turn selects the answer unit after the last user message', async () => {
  const { session, sys } = sessionWithSystem('reply-multi-node')
  const turn = makeToolReplyTurn(session, 1)
  const events = await session.readEvents()
  const nodes = [...session.surface.nodes]
  assert.deepEqual(nodes, [sys.seq, turn.userSeq, turn.callSeq, turn.resultSeq, turn.finalSeq])

  const range = selectCurrentReplyRange(session, events, 1)
  assert.ok(range)
  assert.equal(range.turn, 1)
  assert.equal(range.start, turn.callSeq)
  assert.equal(range.end, turn.finalSeq)
  assert.equal(range.startIdx, 2)
  assert.equal(range.endIdx, nodes.length - 1)
  assert.deepEqual(range.shadowedSeqs, [turn.callSeq, turn.resultSeq, turn.finalSeq])
  assert.equal(range.shadowedSeqs.length, 3)
  for (const seq of [sys.seq, turn.userSeq]) {
    assert.ok(!range.shadowedSeqs.includes(seq), `answer range must not contain seq ${seq}`)
  }
  assert.equal(checkTurnRange(session, range), null)
  assert.deepEqual(selectLatestReplyRange(session, events), range)
})

test('selectCurrentReplyRange: returns null when a user message trails the earlier reply', async () => {
  const { session } = sessionWithSystem('reply-trailing-user')
  const turn = makeReplyTurn(session, 1)
  const trailing = session.append('user/message', user('late user or injected context'), { surfaceOp: 'append' })
  const events = await session.readEvents()

  assert.equal(selectCurrentReplyRange(session, events, 1), null)
  assert.equal(selectLatestReplyRange(session, events), null)
  assert.ok(session.surface.nodes.includes(turn.answerSeq))
})

test('selectCurrentReplyRange: returns null when a tool result trails a text-bearing assistant', async () => {
  const { session } = sessionWithSystem('reply-trailing-tool-result')
  const userSeq = startTurn(session, 1)
  session.append('step/start', { turn: 1, step: 1 })
  const call = appendAssistant(session, 1, [
    { type: 'text', text: 'I will read the file.' },
    { type: 'tool-call', id: 'call-trailing', name: 'read', arguments: '{}' },
  ], 1)
  session.append('tool/call', { turn: 1, step: 1, callId: 'call-trailing', name: 'read', arguments: '{}' })
  const result = session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({
      callId: 'call-trailing',
      content: [{ type: 'text', text: 'tool output' }],
      isError: false,
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  const events = await session.readEvents()

  assert.deepEqual(session.surface.nodes.slice(1), [userSeq, call.seq, result.seq])
  assert.equal(selectCurrentReplyRange(session, events, 1), null)
  assert.equal(selectLatestReplyRange(session, events), null)
})

test('selectCurrentReplyRange: returns null for a last assistant without a non-empty text block', async () => {
  const cases = [
    ['reasoning only', [{ type: 'reasoning', text: 'private reasoning' }]],
    ['tool-call only', [{ type: 'tool-call', id: 'call-only', name: 'read', arguments: '{}' }]],
    ['empty text', [{ type: 'text', text: '' }]],
    ['whitespace text', [{ type: 'text', text: ' \n\t ' }]],
    ['empty content', []],
    ['empty text with reasoning', [
      { type: 'reasoning', text: 'private reasoning' },
      { type: 'text', text: '' },
    ]],
  ]

  for (const [index, [label, content]] of cases.entries()) {
    const { session } = sessionWithSystem(`reply-no-visible-text-${index}`)
    startTurn(session, 1)
    session.append('step/start', { turn: 1, step: 1 })
    const last = appendAssistant(session, 1, content, 1)
    session.append('step/end', { turn: 1, step: 1 })
    const events = await session.readEvents()

    assert.equal(session.surface.nodes.at(-1), last.seq, label)
    assert.equal(selectCurrentReplyRange(session, events, 1), null, label)
    assert.equal(selectLatestReplyRange(session, events), null, label)
  }
})

test('selectCurrentReplyRange: accepts a non-empty text block alongside reasoning or empty text', async () => {
  const { session } = sessionWithSystem('reply-visible-text-among-blocks')
  const userSeq = startTurn(session, 1)
  session.append('step/start', { turn: 1, step: 1 })
  const final = appendAssistant(session, 1, [
    { type: 'reasoning', text: 'private reasoning' },
    { type: 'text', text: '' },
    { type: 'text', text: 'visible answer' },
  ], 1)
  session.append('step/end', { turn: 1, step: 1 })
  const events = await session.readEvents()

  const range = selectCurrentReplyRange(session, events, 1)
  assert.ok(range)
  assert.equal(range.turn, 1)
  assert.equal(range.start, final.seq)
  assert.equal(range.end, final.seq)
  assert.equal(range.startIdx, session.surface.nodes.length - 1)
  assert.equal(range.endIdx, session.surface.nodes.length - 1)
  assert.deepEqual(range.shadowedSeqs, [final.seq])
  assert.ok(!range.shadowedSeqs.includes(userSeq))
  assert.equal(checkTurnRange(session, range), null)
  assert.deepEqual(selectLatestReplyRange(session, events), range)
})

test('selectCurrentReplyRange: stays inside the requested current turn, never older replies or tails', async () => {
  const { session, sys } = sessionWithSystem('reply-turn-boundary')
  const t1 = makeReplyTurn(session, 1)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const t2 = makeReplyTurn(session, 2)
  const events = await session.readEvents()
  const nodes = [...session.surface.nodes]
  assert.deepEqual(nodes, [sys.seq, t1.userSeq, t1.answerSeq, t2.userSeq, t2.answerSeq])

  const r2 = selectCurrentReplyRange(session, events, 2)
  assert.ok(r2)
  assert.equal(r2.turn, 2)
  assert.equal(r2.start, t2.answerSeq)
  assert.equal(r2.end, t2.answerSeq)
  assert.equal(r2.startIdx, nodes.length - 1)
  assert.equal(r2.endIdx, nodes.length - 1)
  assert.deepEqual(r2.shadowedSeqs, [t2.answerSeq])
  assert.ok(!r2.shadowedSeqs.includes(t1.answerSeq))
  assert.ok(!r2.shadowedSeqs.includes(t2.userSeq))
  assert.ok(!r2.shadowedSeqs.includes(sys.seq))
  assert.equal(checkTurnRange(session, r2), null)
  assert.deepEqual(selectLatestReplyRange(session, events), r2)

  // A stale turn argument must not relabel the later surface tail as turn 1.
  assert.equal(selectCurrentReplyRange(session, events, 1), null)
})

test('selectLatestReplyRange: returns null without a turn and never falls back from the latest turn', async () => {
  const empty = makeSession('reply-latest-empty')
  const emptyEvents = await empty.readEvents()
  assert.equal(selectCurrentReplyRange(empty, emptyEvents, 1), null)
  assert.equal(selectLatestReplyRange(empty, emptyEvents), null)

  const { session, sys } = sessionWithSystem('reply-latest-turn')
  const t1 = makeReplyTurn(session, 1)
  let events = await session.readEvents()
  const r1 = selectLatestReplyRange(session, events)
  assert.ok(r1)
  assert.equal(r1.turn, 1)
  assert.deepEqual(r1.shadowedSeqs, [t1.answerSeq])
  assert.equal(checkTurnRange(session, r1), null)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  // Turn 2 is now the latest turn but has only a user node. Its missing reply
  // must not fall back to turn 1's still-visible answer.
  session.append('turn/start', { turn: 2 })
  session.append('user/message', user('user 2'), { surfaceOp: 'append' })
  events = await session.readEvents()
  assert.equal(selectCurrentReplyRange(session, events, 2), null)
  assert.equal(selectLatestReplyRange(session, events), null)

  session.append('step/start', { turn: 2, step: 1 })
  const answer2 = appendAssistant(session, 2, [{ type: 'text', text: 'answer 2' }], 1)
  session.append('step/end', { turn: 2, step: 1 })
  events = await session.readEvents()
  const r2 = selectLatestReplyRange(session, events)
  assert.ok(r2)
  assert.equal(r2.turn, 2)
  assert.equal(r2.start, answer2.seq)
  assert.equal(r2.end, answer2.seq)
  assert.equal(r2.startIdx, session.surface.nodes.length - 1)
  assert.equal(r2.endIdx, session.surface.nodes.length - 1)
  assert.deepEqual(r2.shadowedSeqs, [answer2.seq])
  assert.ok(!r2.shadowedSeqs.includes(sys.seq))
  assert.equal(checkTurnRange(session, r2), null)
  assert.deepEqual(selectCurrentReplyRange(session, events, 2), r2)
  assert.equal(selectCurrentReplyRange(session, events, 1), null)
})

test('selectCurrentReplyRange: a legacy whole-turn checkpoint is returned as one already-compacted node', async () => {
  const { session, sys } = sessionWithSystem('reply-compacted-whole-turn')
  const t1 = makeReplyTurn(session, 1)
  await compactSurfaceRegion(
    deps, session, t1.userSeq, t1.answerSeq, { session },
    { owner: 'current-turn', stability: 'whole-surface' },
  )
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const events = await session.readEvents()
  const nodes = [...session.surface.nodes]
  const checkpointSeq = nodes.at(-1)
  assert.ok(checkpointSeq !== undefined && checkpointSeq !== t1.answerSeq)
  assert.deepEqual(nodes, [sys.seq, checkpointSeq])

  const range = selectCurrentReplyRange(session, events, 1)
  assert.ok(range)
  assert.equal(range.turn, 1)
  assert.equal(range.start, checkpointSeq)
  assert.equal(range.end, checkpointSeq)
  assert.equal(range.startIdx, nodes.length - 1)
  assert.equal(range.endIdx, nodes.length - 1)
  assert.deepEqual(range.shadowedSeqs, [checkpointSeq])
  assert.equal(isCompactedCheckpointRange(events, range), true)
  assert.equal(checkTurnRange(session, range), null)
  assert.deepEqual(selectLatestReplyRange(session, events), range)
})

test('selectCurrentReplyRange: answer-unit compaction returns its single checkpoint range', async () => {
  const { session, sys } = sessionWithSystem('reply-compacted-reply-only')
  const turn = makeToolReplyTurn(session, 1)
  const reply = selectCurrentReplyRange(session, await session.readEvents(), 1)
  assert.ok(reply)
  assert.deepEqual(reply.shadowedSeqs, [turn.callSeq, turn.resultSeq, turn.finalSeq])
  await compactSurfaceRegion(
    deps, session, reply.start, reply.end, { session },
    { owner: 'current-turn', stability: 'whole-surface' },
  )
  const events = await session.readEvents()
  const nodes = [...session.surface.nodes]
  assert.equal(nodes.length, 3)
  assert.deepEqual(nodes.slice(0, 2), [sys.seq, turn.userSeq])
  const checkpointSeq = nodes[2]
  assert.ok(checkpointSeq !== undefined && checkpointSeq !== turn.finalSeq)

  const range = selectCurrentReplyRange(session, events, 1)
  assert.ok(range)
  assert.equal(range.turn, 1)
  assert.equal(range.start, checkpointSeq)
  assert.equal(range.end, checkpointSeq)
  assert.equal(range.startIdx, 2)
  assert.equal(range.endIdx, 2)
  assert.deepEqual(range.shadowedSeqs, [checkpointSeq])
  assert.equal(isCompactedCheckpointRange(events, range), true)
  assert.equal(checkTurnRange(session, range), null)
  assert.deepEqual(selectLatestReplyRange(session, events), range)
})
