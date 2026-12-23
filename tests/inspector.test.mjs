import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  INSPECTOR_STATE_VERSION,
  INSPECTOR_NODE_CHAR_LIMIT,
  INSPECTOR_SUMMARY_CHAR_LIMIT,
  RESHAPE_INSPECTOR_PROJECTION,
  applyInspectorEvent,
  initialInspectorState,
  inspectorStateSchema,
  reshapeInspectorProjection,
} from '../lib/inspector.js'

function appended(seq, type, data) {
  return { seq, type, data, surfaceOp: 'append' }
}

function summary(seq, compactionId, shadowedSeqs, extra = {}) {
  return {
    seq,
    type: 'compaction/summary',
    data: {
      compactionId,
      shadowedSeqs,
      shadowedTokenCount: 321,
      provider: 'strata',
      model: 'summary-model',
      summary: [{ type: 'text', text: 'visible summary' }],
      rawOutput: [{ type: 'text', text: 'PRIVATE RAW OUTPUT MUST NEVER APPEAR' }],
      ...extra,
    },
  }
}

function replacement(seq, compactionId, startSeq, endSeq, summaryText) {
  return {
    seq,
    type: 'user/message',
    surfaceOp: { op: 'replace', startSeq, endSeq },
    data: {
      role: 'user',
      source: { kind: 'compact-checkpoint', compactionId },
      content: [
        { type: 'text', text: 'Automatic checkpoint preamble\n\n<compacted-summary>' },
        { type: 'text', text: summaryText },
        { type: 'text', text: '</compacted-summary>' },
      ],
    },
  }
}

function compactionState() {
  let state = initialInspectorState()
  state = applyInspectorEvent(state, appended(7, 'system/message', {
    message: { role: 'system', content: [{ type: 'text', text: 'system head' }] },
  }))
  state = applyInspectorEvent(state, appended(8, 'user/message', {
    role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'original question' }],
  }))
  state = applyInspectorEvent(state, appended(9, 'assistant/message', {
    message: {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'PRIVATE CHAIN OF THOUGHT' },
        { type: 'text', text: 'original answer' },
      ],
    },
  }))
  state = applyInspectorEvent(state, {
    seq: 10, type: 'compaction/start', time: 1000,
    data: { compactionId: 'c1', turn: null },
  })
  const summarized = { ...summary(11, 'c1', [8, 9]), time: 2000 }
  state = applyInspectorEvent(state, summarized)
  const replaced = {
    ...replacement(12, 'c1', 8, 9, '<compacted-summary>rendered safe checkpoint</compacted-summary>'),
    time: 3000,
  }
  state = applyInspectorEvent(state, replaced)
  return applyInspectorEvent(state, {
    seq: 13, type: 'compaction/end', time: 4000, data: { compactionId: 'c1' },
  })
}

test('the inspector projection is registered under a stable, summary-excluded wire view', () => {
  assert.equal(RESHAPE_INSPECTOR_PROJECTION, 'reshapeContextInspector')
  assert.equal(INSPECTOR_STATE_VERSION, 3)
  assert.equal(reshapeInspectorProjection.key, RESHAPE_INSPECTOR_PROJECTION)
  assert.equal(reshapeInspectorProjection.stateVersion, 3)
  assert.equal(reshapeInspectorProjection.wire.summary, false)
  assert.equal(typeof reshapeInspectorProjection.apply, 'function')
  assert.equal(inspectorStateSchema.safeParse(initialInspectorState()).success, true)
  assert.equal(initialInspectorState().version, 3)
})

test('append folding exposes display text and categories but omits reasoning and private source payloads', () => {
  let state = initialInspectorState()
  const raw = {
    seq: 1, type: 'assistant/message', surfaceOp: 'append',
    data: {
      message: {
        role: 'assistant', content: [{ type: 'reasoning', text: 'DO_NOT_SHOW_REASONING' }, { type: 'text', text: 'answer' }],
      },
    },
    private: 'DO_NOT_COPY_EVENT_OBJECT',
  }
  state = applyInspectorEvent(state, raw)
  assert.deepEqual(state.surface[0], {
    seq: 1,
    category: 'assistant',
    sourceKind: null,
    chars: 6,
    text: 'answer',
    truncated: false,
    hiddenReasoningChars: 'DO_NOT_SHOW_REASONING'.length,
    blockTypes: ['reasoning', 'text'],
  })
  const serialized = JSON.stringify(state)
  assert.equal(serialized.includes('DO_NOT_SHOW_REASONING'), false)
  assert.equal(serialized.includes('DO_NOT_COPY_EVENT_OBJECT'), false)

  state = applyInspectorEvent(state, appended(2, 'user/message', {
    role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'injected metadata' }],
  }))
  assert.equal(state.surface[1].category, 'context')
  assert.equal(state.surface[1].sourceKind, 'runtime-context')
})

test('a real summary followed by replace captures the exact original nodes and committed checkpoint', () => {
  const state = compactionState()
  assert.deepEqual(state.surface.map(node => [node.seq, node.category]), [[7, 'system'], [12, 'checkpoint']])
  assert.equal(state.totalCompactions, 1)
  assert.equal(state.pending, null)
  const comparison = state.lastCompaction
  assert.equal(comparison.compactionId, 'c1')
  assert.equal(comparison.summarySeq, 11)
  assert.equal(comparison.replacementSeq, 12)
  assert.equal(comparison.provider, 'strata')
  assert.equal(comparison.model, 'summary-model')
  assert.equal(comparison.shadowedTokens, 321)
  assert.deepEqual(comparison.before.map(node => [node.seq, node.category]), [[8, 'user'], [9, 'assistant']])
  assert.equal(comparison.before[0].text, 'original question')
  assert.match(comparison.before[1].text, /original answer/)
  assert.equal(comparison.before[1].hiddenReasoningChars, 'PRIVATE CHAIN OF THOUGHT'.length)
  assert.equal(comparison.after.seq, 12)
  assert.equal(comparison.after.category, 'checkpoint')
  assert.match(comparison.after.text, /rendered safe checkpoint/)
  assert.equal(JSON.stringify(state).includes('PRIVATE RAW OUTPUT MUST NEVER APPEAR'), false)
  assert.equal(JSON.stringify(state).includes('PRIVATE CHAIN OF THOUGHT'), false)
  assert.equal(inspectorStateSchema.safeParse(state).success, true)
  assert.equal(state.lastAttempt.status, 'succeeded')
  assert.equal(state.lastAttempt.trigger, 'manual')
  assert.equal(state.lastAttempt.startedSeq, 10)
  assert.equal(state.lastAttempt.startedAtMs, 1000)
  assert.equal(state.lastAttempt.finishedSeq, 13)
  assert.equal(state.lastAttempt.elapsedMs, 3000)
  assert.equal(state.lastAttempt.reason, null)
  assert.equal(state.lastAttempt.provider, 'strata')
  assert.equal(state.lastAttempt.model, 'summary-model')
  assert.equal(state.lastAttempt.summaryChars, 'visible summary'.length)
  assert.equal(state.lastAttempt.shadowedTokens, 321)
  assert.equal(state.lastAttempt.shadowedNodes, 2)
  assert.equal(state.lastAttempt.replacementSeq, 12)
  assert.equal(state.lastAttempt.usage, null)
})

test('late append and unrelated events preserve committed comparison identity; a new summary replaces only its own range', () => {
  let state = compactionState()
  const previous = state.lastCompaction
  const beforeUnrelated = state
  assert.equal(applyInspectorEvent(state, { seq: 14, type: 'turn/start', data: { turn: 2 } }), beforeUnrelated)
  state = applyInspectorEvent(state, appended(15, 'user/message', {
    role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'later question' }],
  }))
  state = applyInspectorEvent(state, appended(16, 'assistant/message', {
    message: { role: 'assistant', content: [{ type: 'text', text: 'later answer' }] },
  }))
  assert.equal(state.lastCompaction, previous)
  state = applyInspectorEvent(state, summary(17, 'c2', [15, 16], {
    shadowedTokenCount: 222, provider: 'route-b', model: 'model-b',
  }))
  assert.deepEqual(state.lastCompaction, previous, 'pending summary alone must not rewrite the committed comparison')
  state = applyInspectorEvent(state, replacement(18, 'c2', 15, 16, 'second checkpoint only'))
  assert.deepEqual(state.surface.map(node => node.seq), [7, 12, 18])
  assert.deepEqual(state.lastCompaction.before.map(node => node.seq), [15, 16])
  assert.equal(state.lastCompaction.after.seq, 18)
  assert.equal(state.lastCompaction.shadowedTokens, 222)
  assert.equal(state.totalCompactions, 2)
})

test('plain range replacement removes the inclusive surface slice without changing the last summary comparison', () => {
  let state = compactionState()
  const summaryBefore = state.lastCompaction
  state = applyInspectorEvent(state, {
    seq: 30,
    type: 'system/message',
    surfaceOp: { op: 'replace', startSeq: 7, endSeq: 7 },
    data: { message: { role: 'system', content: [{ type: 'text', text: 'refreshed system head' }] } },
  })
  assert.deepEqual(state.surface.map(node => [node.seq, node.category]), [[30, 'system'], [12, 'checkpoint']])
  assert.equal(state.lastCompaction, summaryBefore)
  assert.equal(state.totalCompactions, 1)
})

test('display text is bounded for both messages and checkpoints, and incomplete summary handoffs are cleared', () => {
  let state = initialInspectorState()
  const huge = 'x'.repeat(INSPECTOR_NODE_CHAR_LIMIT + 100)
  state = applyInspectorEvent(state, appended(1, 'user/message', {
    role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: huge }],
  }))
  assert.equal(state.surface[0].chars, huge.length)
  assert.equal(state.surface[0].text.length, INSPECTOR_NODE_CHAR_LIMIT)
  assert.equal(state.surface[0].truncated, true)

  const longCheckpoint = 'y'.repeat(INSPECTOR_SUMMARY_CHAR_LIMIT + 10)
  state = applyInspectorEvent(state, appended(2, 'user/message', {
    role: 'user', source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: longCheckpoint }],
  }))
  assert.equal(state.surface[1].text.length, INSPECTOR_SUMMARY_CHAR_LIMIT)
  assert.equal(state.surface[1].truncated, true)
  assert.ok(INSPECTOR_SUMMARY_CHAR_LIMIT > INSPECTOR_NODE_CHAR_LIMIT)

  const withPending = applyInspectorEvent(state, summary(3, 'abandoned', [1]))
  assert.equal(withPending.pending.kind, 'summary')
  const afterFailedSummary = applyInspectorEvent(withPending, {
    seq: 4, type: 'compaction/end', data: { error: 'summary is not smaller than the shadowed content' },
  })
  assert.equal(afterFailedSummary.pending, null)
  assert.equal(afterFailedSummary.lastCompaction, null)
  assert.equal(afterFailedSummary.surface.length, 2)
  assert.equal(afterFailedSummary.lastAttempt.status, 'failed')
  assert.equal(afterFailedSummary.lastAttempt.reason, 'summary_not_smaller')
})
