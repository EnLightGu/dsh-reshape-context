import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  applyInspectorEvent,
  classifyAttemptError,
  initialInspectorState,
  inspectorStateSchema,
} from '../lib/inspector.js'
import { classifyFailure } from '../lib/diagnostics.js'
import { StagedSummaryBudgetError, SummaryFallbackError } from '../lib/summarize.js'

const append = (seq, type, data) => ({ seq, type, data, surfaceOp: 'append' })
const start = (seq, compactionId, time, turn = null) => ({
  seq, type: 'compaction/start', time, data: { compactionId, turn },
})
const summary = (seq, compactionId, time, extra = {}) => ({
  seq,
  type: 'compaction/summary',
  time,
  data: {
    compactionId,
    shadowedSeqs: [1, 2],
    shadowedTokenCount: 370,
    provider: 'strata-local',
    model: 'inkling-2-mini-sq-15',
    maxTokens: 3072,
    usage: {
      inputTokens: 1875, outputTokens: 1297, totalTokens: 20580, cacheReadTokens: 17408,
      secretNestedValue: 'DO_NOT_COPY_USAGE_EXTENSION',
    },
    summary: [{ type: 'text', text: 'VISIBLE SUMMARY ONLY' }],
    rawOutput: [
      { type: 'reasoning', text: 'DO_NOT_COPY_RAW_REASONING' },
      { type: 'text', text: 'DO_NOT_COPY_RAW_PROVIDER_TEXT' },
    ],
    ...extra,
  },
})
const replacement = (seq, compactionId, time, text = 'safe checkpoint') => ({
  seq,
  type: 'user/message',
  time,
  surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 },
  data: {
    role: 'user',
    source: { kind: 'compact-checkpoint', compactionId },
    content: [
      { type: 'text', text: 'Automatic preamble' },
      { type: 'text', text: `<compacted-summary>${text}</compacted-summary>` },
    ],
  },
})
const end = (seq, compactionId, time, extra = {}) => ({
  seq, type: 'compaction/end', time, data: { compactionId, ...extra },
})

function originals() {
  let state = initialInspectorState()
  state = applyInspectorEvent(state, append(1, 'user/message', {
    role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'ORIGINAL USER PASSAGE' }],
  }))
  return applyInspectorEvent(state, append(2, 'assistant/message', {
    message: { role: 'assistant', content: [{ type: 'text', text: 'ORIGINAL ANSWER' }] },
  }))
}

test('a committed summary exposes safe route, counts, timing and numeric usage', () => {
  let state = originals()
  state = applyInspectorEvent(state, start(3, 'c-success', 1000))
  assert.deepEqual(
    { status: state.lastAttempt.status, trigger: state.lastAttempt.trigger, startedSeq: state.lastAttempt.startedSeq },
    { status: 'running', trigger: 'manual', startedSeq: 3 },
  )
  assert.equal(state.lastAttempt.startedAtMs, 1000)
  assert.equal(state.lastAttempt.finishedSeq, null)
  assert.equal(inspectorStateSchema.safeParse(state).success, true)

  state = applyInspectorEvent(state, summary(4, 'c-success', 2000))
  assert.equal(state.lastAttempt.status, 'running')
  assert.equal(state.lastAttempt.provider, 'strata-local')
  assert.equal(state.lastAttempt.model, 'inkling-2-mini-sq-15')
  assert.equal(state.lastAttempt.summaryChars, 'VISIBLE SUMMARY ONLY'.length)
  assert.equal(state.lastAttempt.shadowedNodes, 2)
  assert.equal(state.lastAttempt.shadowedTokens, 370)
  assert.equal(state.lastAttempt.maxTokens, 3072)
  assert.equal(state.lastAttempt.replacementSeq, null)
  assert.deepEqual(state.lastAttempt.usage, {
    inputTokens: 1875, outputTokens: 1297, totalTokens: 20580, cacheReadTokens: 17408,
  })

  state = applyInspectorEvent(state, replacement(5, 'c-success', 3000))
  assert.equal(state.lastAttempt.status, 'running')
  assert.equal(state.lastAttempt.replacementSeq, 5)
  assert.equal(state.lastCompaction.replacementSeq, 5)
  assert.equal(state.totalCompactions, 1)

  state = applyInspectorEvent(state, end(6, 'c-success', 3500))
  assert.equal(state.lastAttempt.status, 'succeeded')
  assert.equal(state.lastAttempt.startedSeq, 3)
  assert.equal(state.lastAttempt.finishedSeq, 6)
  assert.equal(state.lastAttempt.elapsedMs, 2500)
  assert.equal(state.lastAttempt.reason, null)
  assert.equal(state.lastAttempt.timeoutMs, null)
  assert.equal(state.pending, null)
  assert.equal(inspectorStateSchema.safeParse(state).success, true)

  const serialized = JSON.stringify(state)
  for (const privateText of [
    'DO_NOT_COPY_RAW_REASONING', 'DO_NOT_COPY_RAW_PROVIDER_TEXT', 'DO_NOT_COPY_USAGE_EXTENSION',
  ]) assert.equal(serialized.includes(privateText), false, `${privateText} must never enter the projection`)
  assert.equal(state.surface.some(node => node.category === 'checkpoint'), true)
  assert.equal(serialized.includes('ORIGINAL USER PASSAGE'), true, 'normal visible before/after data remains available')
})

test('a timed-out transaction reports only a classified failure, bounded timeout and elapsed time', () => {
  let state = originals()
  state = applyInspectorEvent(state, start(3, 'c-timeout', 1000))
  const rawError = 'reshape-context: structured summary failed (pi-ai stream idle timeout after 300000ms); '
    + 'fallback also failed (pi-ai stream idle timeout after 300000ms); provider-body sk-DO-NOT-COPY'
  state = applyInspectorEvent(state, end(4, 'c-timeout', 601000, { error: rawError }))
  assert.equal(state.lastAttempt.status, 'failed')
  assert.equal(state.lastAttempt.reason, 'timeout')
  assert.equal(state.lastAttempt.timeoutMs, 300000)
  assert.equal(state.lastAttempt.elapsedMs, 600000)
  assert.equal(state.lastAttempt.startedSeq, 3)
  assert.equal(state.lastAttempt.finishedSeq, 4)
  assert.equal(state.lastCompaction, null, 'a failed attempt must not fabricate a committed comparison')
  assert.deepEqual(state.surface.map(node => node.seq), [1, 2], 'the original surface is intact')
  assert.equal(state.pending, null)
  assert.equal(inspectorStateSchema.safeParse(state).success, true)
  assert.equal(JSON.stringify(state).includes('sk-DO-NOT-COPY'), false)
  assert.equal(JSON.stringify(state).includes('fallback also failed'), false)

  state = applyInspectorEvent(state, start(5, 'c-turn', 701000, 3))
  assert.equal(state.lastAttempt.trigger, 'automatic', 'an in-turn lifecycle is an automatic/rescue attempt')
  state = applyInspectorEvent(state, end(6, 'c-turn', 702000, { error: 'MAX_TOKENS' }))
  assert.equal(state.lastAttempt.reason, 'summary_truncated')
  assert.equal(state.lastAttempt.elapsedMs, 1000)
})

test('persisted failure text is classified into small safe reasons without copying the error', () => {
  assert.deepEqual(classifyAttemptError('request timed out after 12500 ms'), { reason: 'timeout', timeoutMs: 12500 })
  assert.deepEqual(classifyAttemptError('idle timeout after 300000ms'), { reason: 'timeout', timeoutMs: 300000 })
  assert.deepEqual(classifyAttemptError(new Error('operation was cancelled by user')), { reason: 'cancelled', timeoutMs: null })
  assert.deepEqual(classifyAttemptError('MAX_TOKENS'), { reason: 'summary_truncated', timeoutMs: null })
  assert.deepEqual(classifyAttemptError('summary is not smaller than the shadowed content'), { reason: 'summary_not_smaller', timeoutMs: null })
  assert.deepEqual(classifyAttemptError('the selected span changed during summarization'), { reason: 'changed', timeoutMs: null })
  assert.deepEqual(classifyAttemptError('compaction already in progress'), { reason: 'busy', timeoutMs: null })
  assert.deepEqual(
    classifyAttemptError('reshape-context: staged summary call budget exhausted after 2 auxiliary call(s) (maxStagedCalls=2, inputChunks=3); no checkpoint was committed.'),
    { reason: 'staged_budget_exhausted', timeoutMs: null },
  )
  assert.deepEqual(classifyAttemptError('structured summary failed: checkpoint schema validation rejected output'), { reason: 'checkpoint_invalid', timeoutMs: null })
  assert.deepEqual(classifyAttemptError('upstream summary service returned HTTP 503'), { reason: 'summary_failed', timeoutMs: null })
  assert.deepEqual(classifyAttemptError('unexpected transport failure'), { reason: 'failed', timeoutMs: null })
})

test('staged budget exhaustion has a dedicated small failure reason, including after fallback wrapping', () => {
  const budget = new StagedSummaryBudgetError(2, 2, 3)
  assert.equal(classifyFailure(budget, { timedOut: false, aborted: false }), 'staged_budget_exhausted')
  const wrapped = new SummaryFallbackError(new Error('structured output invalid'), budget)
  assert.equal(classifyFailure(wrapped, { timedOut: false, aborted: false }), 'staged_budget_exhausted')
})

test('native-cloud delivery bookkeeping inside a compaction is passive and does not erase a successful attempt', () => {
  let state = originals()
  state = applyInspectorEvent(state, start(3, 'c-cloud', 1000, 4))
  const afterDelivery = applyInspectorEvent(state, {
    seq: 4,
    type: 'session-log-deepseek/delivery-accepted',
    time: 1200,
    data: { sessionId: 'fake-session', throughSeq: 3, sessionFormatVersion: 4 },
  })
  assert.equal(afterDelivery, state, 'the passive upload watermark must not perturb pending or lastAttempt')
  state = applyInspectorEvent(afterDelivery, summary(5, 'c-cloud', 2000, {
    provider: 'deepseek-official', model: 'deepseek-flash',
  }))
  state = applyInspectorEvent(state, replacement(6, 'c-cloud', 3000))
  state = applyInspectorEvent(state, end(7, 'c-cloud', 3500))
  assert.equal(state.lastAttempt.status, 'succeeded')
  assert.equal(state.lastAttempt.trigger, 'automatic')
  assert.equal(state.lastAttempt.startedSeq, 3)
  assert.equal(state.lastAttempt.elapsedMs, 2500)
  assert.equal(state.lastAttempt.provider, 'deepseek-official')
  assert.equal(state.lastAttempt.model, 'deepseek-flash')
  assert.equal(state.lastAttempt.replacementSeq, 6)
  assert.equal(state.lastCompaction.replacementSeq, 6)

  // The passive event is not itself evidence that a start-only attempt finished;
  // it still becomes interrupted when a genuinely unrelated durable event arrives.
  const startOnly = applyInspectorEvent(originals(), start(3, 'c-start-only', 1000))
  const stillRunning = applyInspectorEvent(startOnly, {
    seq: 4, type: 'session-log-deepseek/delivery-accepted', time: 1200, data: { throughSeq: 3 },
  })
  assert.equal(stillRunning.lastAttempt.status, 'running')
  const interrupted = applyInspectorEvent(stillRunning, { seq: 5, type: 'turn/end', data: { turn: 2, reason: 'interrupted' } })
  assert.equal(interrupted.lastAttempt.status, 'interrupted')
})

test('every durable prefix folds deterministically and incomplete attempts stay visibly incomplete', () => {
  // These are exactly the durable prefixes an abrupt stop can leave for our
  // projection: start-only, start+summary, and start+summary+replace (+end).
  const events = [
    start(3, 'c-prefix', 1000),
    summary(4, 'c-prefix', 2000),
    replacement(5, 'c-prefix', 3000),
    end(6, 'c-prefix', 3500),
  ]
  const original = originals()
  const states = [original]
  let state = original
  for (const event of events) {
    state = applyInspectorEvent(state, event)
    states.push(state)
    assert.equal(inspectorStateSchema.safeParse(state).success, true)
  }
  assert.equal(states[1].lastAttempt.status, 'running')
  assert.equal(states[2].lastAttempt.provider, 'strata-local')
  assert.equal(states[2].lastCompaction, null)
  assert.equal(states[3].lastAttempt.status, 'running')
  assert.equal(states[3].lastAttempt.replacementSeq, 5)
  assert.equal(states[3].lastCompaction.replacementSeq, 5)
  assert.equal(states[4].lastAttempt.status, 'succeeded')

  // Once an unrelated durable event arrives, an unclosed start can no longer
  // be presented as still in progress. The projection invents no close event.
  const startOnly = applyInspectorEvent(states[1], { seq: 20, type: 'turn/end', data: { turn: 1, reason: 'interrupted' } })
  assert.equal(startOnly.lastAttempt.status, 'interrupted')
  assert.equal(startOnly.lastAttempt.reason, 'interrupted')
  assert.equal(startOnly.lastAttempt.finishedSeq, null)
  assert.equal(startOnly.lastCompaction, null)
  assert.deepEqual(startOnly.surface.map(node => node.seq), [1, 2])
  assert.equal(applyInspectorEvent(startOnly, { seq: 21, type: 'turn/start', data: { turn: 2 } }), startOnly,
    'an already interrupted attempt is stable across later unrelated events')

  const summaryOnly = applyInspectorEvent(states[2], { seq: 20, type: 'session/end-seed', data: {} })
  assert.equal(summaryOnly.lastAttempt.status, 'interrupted')
  assert.equal(summaryOnly.pending, null)
  assert.equal(summaryOnly.lastCompaction, null)
  assert.deepEqual(summaryOnly.surface.map(node => node.seq), [1, 2])

  const replaceOnly = applyInspectorEvent(states[3], { seq: 20, type: 'turn/end', data: { turn: 3, reason: 'interrupted' } })
  assert.equal(replaceOnly.lastAttempt.status, 'interrupted')
  assert.equal(replaceOnly.lastAttempt.replacementSeq, 5, 'the client can distinguish interrupted-before vs interrupted-after-replace')
  assert.equal(replaceOnly.lastCompaction.replacementSeq, 5)
  assert.deepEqual(replaceOnly.surface.map(node => node.seq), [5])
})
