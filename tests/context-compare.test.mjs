import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  COMPARE_ACTIVITY_HISTORY_LIMIT,
  COMPARE_COMPACTION_HISTORY_LIMIT,
  COMPARE_FULL_SNAPSHOT_LIMIT,
  COMPARE_STATE_VERSION,
  RESHAPE_COMPARE_PROJECTION,
  applyCompareEvent,
  compareStateSchema,
  compareView,
  compareViewSchema,
  initialCompareState,
  reshapeContextCompareProjection,
} from '../lib/context-compare.js'
import { RESHAPE_SIDEBAR_RECORD } from '../lib/sidebar.js'

const BASE = 1_700_000_000_000
const SECRET_RAW_OUTPUT = 'SECRET_RAW_SUMMARY_OUTPUT_MUST_NOT_LEAK'
const SECRET_REASONING = 'SECRET_CHAIN_OF_THOUGHT_MUST_NOT_LEAK'
const SECRET_CANDIDATE = 'SECRET_PENDING_CANDIDATE_BODY_MUST_NOT_LEAK'
const SECRET_PROVIDER_ERROR = 'SECRET_PROVIDER_ERROR_TEXT_MUST_NOT_LEAK'

function appended(seq, type, data, time) {
  return { seq, type, data, time, surfaceOp: 'append' }
}

function sidebarActivity(seq, time, record) {
  return { seq, time, type: RESHAPE_SIDEBAR_RECORD, data: { version: 1, kind: 'attempt', ...record }, ignorable: true }
}

function manualCandidate(provider, model, shadowedSeqs) {
  return {
    startSeq: shadowedSeqs[0], endSeq: shadowedSeqs[shadowedSeqs.length - 1],
    shadowedSeqs, shadowedTokenCount: 123, shadowedRouteTokenCount: 111,
    framedSummaryTokenCount: 12,
    summary: [{ type: 'text', text: SECRET_CANDIDATE }],
    provider, model,
  }
}

/**
 * A compact, wholly synthetic conversation covering:
 * manual candidate → stale → adopt, automatic failure without replacement,
 * then automatic success that preserves the old checkpoint. Sidebar activity
 * records carry the real generation durations while compaction lifecycle
 * timing only covers commit.
 */
function syntheticWorkflow() {
  let seq = 0
  let state = initialCompareState()
  const events = []
  const ids = {}
  const push = event => {
    events.push(event)
    state = applyCompareEvent(state, event)
    return event
  }
  const nextSeq = () => ++seq
  const manualSummary = 'manual visible summary'
  const autoSummary = 'automatic visible summary'
  const provider = 'summary-route'
  const model = 'synthetic-summary-model'

  push({ seq: nextSeq(), type: 'turn/start', time: BASE, data: { turn: 1 } })
  push(appended(nextSeq(), 'system/message', {
    message: { role: 'system', content: [{ type: 'text', text: 'System instructions for the synthetic test.' }] },
  }, BASE + 1))
  ids.firstUser = nextSeq()
  push(appended(ids.firstUser, 'user/message', {
    role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'First synthetic question about the subject.' }],
  }, BASE + 2))
  ids.firstAssistant = nextSeq()
  push(appended(ids.firstAssistant, 'assistant/message', {
    message: {
      role: 'assistant',
      content: [{ type: 'reasoning', text: SECRET_REASONING }, { type: 'text', text: 'First synthetic answer.' }],
    },
  }, BASE + 3))
  push(sidebarActivity(nextSeq(), BASE + 3, {
    attemptId: 'manual-first', mode: 'manual', turn: 1, state: 'running',
    elapsedMs: 0, startedAtMs: BASE + 3,
  }))
  push(sidebarActivity(nextSeq(), BASE + 35_694, {
    attemptId: 'manual-first', mode: 'manual', turn: 1, state: 'ready',
    elapsedMs: 35_691, startedAtMs: BASE + 3,
    provider, model, shadowedNodes: 2, summaryChars: manualSummary.length,
    candidate: manualCandidate(provider, model, [ids.firstUser, ids.firstAssistant]),
  }))
  push({ seq: nextSeq(), type: 'compaction/start', time: BASE + 35_695, data: { compactionId: 'c1', turn: null } })
  push({
    seq: nextSeq(), type: 'compaction/summary', time: BASE + 35_696,
    data: {
      compactionId: 'c1', shadowedSeqs: [ids.firstUser, ids.firstAssistant], shadowedTokenCount: 123,
      provider, model, summary: [{ type: 'text', text: manualSummary }], rawOutput: [{ type: 'text', text: SECRET_RAW_OUTPUT }],
    },
  })
  ids.firstCheckpoint = nextSeq()
  push({
    seq: ids.firstCheckpoint, type: 'user/message', time: BASE + 35_697,
    surfaceOp: { op: 'replace', startSeq: ids.firstUser, endSeq: ids.firstAssistant },
    data: {
      role: 'user', source: { kind: 'compact-checkpoint', compactionId: 'c1' },
      content: [{ type: 'text', text: manualSummary }],
    },
  })
  push({ seq: nextSeq(), type: 'compaction/end', time: BASE + 35_698, data: { compactionId: 'c1' } })
  push(sidebarActivity(nextSeq(), BASE + 35_699, {
    attemptId: 'manual-first', mode: 'manual', turn: 1, state: 'adopted',
    elapsedMs: 35_691, provider, model, shadowedNodes: 2, summaryChars: manualSummary.length,
  }))

  push({ seq: nextSeq(), type: 'turn/start', time: BASE + 40_000, data: { turn: 2 } })
  ids.secondUser = nextSeq()
  push(appended(ids.secondUser, 'user/message', {
    role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'A second synthetic follow-up question.' }],
  }, BASE + 40_001))
  ids.secondAssistant = nextSeq()
  push(appended(ids.secondAssistant, 'assistant/message', {
    message: { role: 'assistant', content: [{ type: 'text', text: 'A second synthetic follow-up answer.' }] },
  }, BASE + 40_002))
  push(sidebarActivity(nextSeq(), BASE + 50_000, {
    attemptId: 'auto-fail', mode: 'auto', turn: 2, state: 'running',
    elapsedMs: 1, startedAtMs: BASE + 50_000, shadowedNodes: 2,
    surfaceTokensBefore: compareView(state).metrics.tokens,
  }))
  push({ seq: nextSeq(), type: 'compaction/start', time: BASE + 50_001, data: { compactionId: 'c2', turn: 2 } })
  push({
    seq: nextSeq(), type: 'compaction/end', time: BASE + 64_570,
    data: { compactionId: 'c2', status: 'error', error: 'summary_failed ' + SECRET_PROVIDER_ERROR },
  })
  push(sidebarActivity(nextSeq(), BASE + 64_572, {
    attemptId: 'auto-fail', mode: 'auto', turn: 2, state: 'failed',
    elapsedMs: 14_572, startedAtMs: BASE + 50_000, shadowedNodes: 2,
    surfaceTokensBefore: compareView(state).metrics.tokens, reason: 'summary_not_smaller',
  }))

  push({ seq: nextSeq(), type: 'turn/start', time: BASE + 70_000, data: { turn: 3 } })
  ids.thirdUser = nextSeq()
  push(appended(ids.thirdUser, 'user/message', {
    role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Third synthetic question before automatic success.' }],
  }, BASE + 70_001))
  ids.thirdAssistant = nextSeq()
  push(appended(ids.thirdAssistant, 'assistant/message', {
    message: { role: 'assistant', content: [{ type: 'text', text: 'Third synthetic answer before automatic success.' }] },
  }, BASE + 70_002))
  const beforeThirdTokens = compareView(state).metrics.tokens
  push(sidebarActivity(nextSeq(), BASE + 80_000, {
    attemptId: 'auto-ok', mode: 'auto', turn: 3, state: 'running',
    elapsedMs: 1, startedAtMs: BASE + 80_000, shadowedNodes: 4, surfaceTokensBefore: beforeThirdTokens,
  }))
  push({ seq: nextSeq(), type: 'compaction/start', time: BASE + 80_001, data: { compactionId: 'c3', turn: 3 } })
  push({
    seq: nextSeq(), type: 'compaction/summary', time: BASE + 80_002,
    data: {
      compactionId: 'c3', shadowedSeqs: [ids.secondUser, ids.secondAssistant, ids.thirdUser, ids.thirdAssistant],
      shadowedTokenCount: 210, provider, model, summary: [{ type: 'text', text: autoSummary }],
      rawOutput: [{ type: 'text', text: SECRET_RAW_OUTPUT + '_AUTO' }],
    },
  })
  ids.secondCheckpoint = nextSeq()
  push({
    seq: ids.secondCheckpoint, type: 'user/message', time: BASE + 80_003,
    surfaceOp: { op: 'replace', startSeq: ids.secondUser, endSeq: ids.thirdAssistant },
    data: {
      role: 'user', source: { kind: 'compact-checkpoint', compactionId: 'c3' },
      content: [{ type: 'text', text: autoSummary }],
    },
  })
  const afterThird = compareView(state).compactions.at(-1)
  push({ seq: nextSeq(), type: 'compaction/end', time: BASE + 96_402, data: { compactionId: 'c3' } })
  push(sidebarActivity(nextSeq(), BASE + 96_403, {
    attemptId: 'auto-ok', mode: 'auto', turn: 3, state: 'applied',
    elapsedMs: 16_402, startedAtMs: BASE + 80_000, shadowedNodes: 4,
    summaryChars: autoSummary.length, surfaceTokensBefore: afterThird.beforeMetrics.tokens,
    surfaceTokensAfter: afterThird.afterMetrics.tokens,
  }))
  return { state, events, view: compareView(state), ids }
}

test('the comparison projection is independent, read-only and summary-excluded', () => {
  assert.equal(RESHAPE_COMPARE_PROJECTION, 'reshapeContextCompare')
  assert.equal(COMPARE_STATE_VERSION, 1)
  assert.equal(reshapeContextCompareProjection.stateVersion, 1)
  assert.equal(reshapeContextCompareProjection.wire.summary, false)
  assert.equal(typeof reshapeContextCompareProjection.apply, 'function')
  assert.equal(compareStateSchema.safeParse(initialCompareState()).success, true)
  const empty = compareView(initialCompareState())
  assert.equal(empty.version, 1)
  assert.equal(empty.metrics.nodes, 0)
  assert.equal(empty.metrics.tokens, 0)
  assert.equal(empty.totalCompactions, 0)
  assert.equal(empty.totalAttempts, 0)
  assert.equal(empty.totalActivities, 0)
  assert.equal(compareViewSchema.safeParse(empty).success, true)
})

test('current whole context and every committed before/after snapshot match the inspector surface', () => {
  const { state, view, ids } = syntheticWorkflow()
  assert.equal(state.inspector.version, 3, 'the existing inspector state version is not changed')
  assert.equal(compareStateSchema.safeParse(state).success, true)
  assert.equal(compareViewSchema.safeParse(view).success, true)
  assert.deepEqual(view.surface.map(node => node.seq), [2, ids.firstCheckpoint, ids.secondCheckpoint])
  assert.deepEqual(view.surface.map(node => node.category), ['system', 'checkpoint', 'checkpoint'])
  assert.equal(view.metrics.nodes, 3)
  assert.equal(view.metrics.nodes, view.surface.length)
  assert.equal(view.metrics.tokens, view.surface.reduce((sum, node) => sum + node.estimatedTokens, 0))
  assert.equal(view.metrics.chars, view.surface.reduce((sum, node) => sum + node.chars, 0))
  assert.equal(view.metrics.byCategory.system.nodes, 1)
  assert.equal(view.metrics.byCategory.checkpoint.nodes, 2)
  for (const node of view.surface) {
    assert.equal(Number.isInteger(node.estimatedTokens) && node.estimatedTokens >= 0, true)
    const category = view.metrics.byCategory[node.category]
    assert.ok(category.tokens >= node.estimatedTokens)
  }

  assert.equal(view.totalCompactions, 2)
  assert.equal(view.compactions.length, 2)
  const [manual, automatic] = view.compactions
  assert.equal(manual.id, 1)
  assert.equal(manual.compactionId, 'c1')
  assert.equal(manual.trigger, 'manual')
  assert.equal(manual.activityId, 'manual-first')
  assert.deepEqual(manual.before.map(node => node.seq), [2, ids.firstUser, ids.firstAssistant])
  assert.deepEqual(manual.after.map(node => node.seq), [2, ids.firstCheckpoint])
  assert.equal(manual.beforeMetrics.nodes, 3)
  assert.equal(manual.afterMetrics.nodes, 2)
  assert.equal(manual.beforeMetrics.byCategory.system.nodes, 1)
  assert.equal(manual.beforeMetrics.byCategory.user.nodes, 1)
  assert.equal(manual.beforeMetrics.byCategory.assistant.nodes, 1)
  assert.equal(manual.afterMetrics.byCategory.checkpoint.nodes, 1)
  assert.equal(manual.afterMetrics.byCategory.system.nodes, 1)
  assert.equal(manual.before[0].text, 'System instructions for the synthetic test.')
  assert.equal(manual.before[1].text, 'First synthetic question about the subject.')
  assert.equal(manual.before[2].hiddenReasoningChars, SECRET_REASONING.length)
  assert.equal(manual.shadowedTokens, 123)
  assert.equal(manual.shadowedNodes, 2)
  assert.equal(manual.summaryChars, 'manual visible summary'.length)
  assert.equal(manual.shadowedTokens === manual.beforeMetrics.tokens, false,
    'committed shadowed-token count and deterministic whole-context estimate are distinct measures')

  assert.equal(automatic.id, 2)
  assert.equal(automatic.compactionId, 'c3')
  assert.equal(automatic.trigger, 'automatic')
  assert.equal(automatic.activityId, 'auto-ok')
  assert.deepEqual(automatic.before.map(node => node.seq),
    [2, ids.firstCheckpoint, ids.secondUser, ids.secondAssistant, ids.thirdUser, ids.thirdAssistant])
  assert.deepEqual(automatic.after.map(node => node.seq), [2, ids.firstCheckpoint, ids.secondCheckpoint])
  assert.equal(automatic.beforeMetrics.nodes, 6)
  assert.equal(automatic.afterMetrics.nodes, 3)
  assert.equal(automatic.beforeMetrics.byCategory.checkpoint.nodes, 1)
  assert.equal(automatic.afterMetrics.byCategory.checkpoint.nodes, 2)
  assert.equal(automatic.beforeMetrics.tokens, automatic.before.reduce((sum, node) => sum + node.estimatedTokens, 0))
  assert.equal(automatic.afterMetrics.tokens, automatic.after.reduce((sum, node) => sum + node.estimatedTokens, 0))
  assert.equal(view.surface[1].seq, ids.firstCheckpoint,
    'the previous checkpoint is retained verbatim; only this turn is replaced')
})

test('actual generation timing covers all attempts and links the right duration to each commit', () => {
  const { state, view } = syntheticWorkflow()
  assert.equal(view.totalActivities, 3, 'running → ready → adopted and other updates count as one attempt')
  assert.equal(view.activities.length, 3)
  assert.equal(view.totalAttempts, 3)
  assert.deepEqual(view.activities.map(activity => [activity.id, activity.mode, activity.turn, activity.state, activity.elapsedMs]), [
    ['manual-first', 'manual', 1, 'adopted', 35_691],
    ['auto-fail', 'auto', 2, 'failed', 14_572],
    ['auto-ok', 'auto', 3, 'applied', 16_402],
  ])
  assert.equal(view.activities[1].reason, 'summary_not_smaller')
  assert.equal(view.activities[1].surfaceTokensBefore > 0, true)
  assert.equal(view.activities[2].surfaceTokensBefore, view.compactions[1].beforeMetrics.tokens)
  assert.equal(view.activities[2].surfaceTokensAfter, view.compactions[1].afterMetrics.tokens)
  const [manual, failed, applied] = [...state.attempts].map(attempt => attempt.elapsedMs)
  assert.equal(manual, 3, 'lifecycle timing only covers the manual adopt commit')
  assert.equal(failed > 14_000 && failed < 14_600, true)
  assert.equal(applied, 16_401)
  assert.equal(view.compactions[0].activityId, 'manual-first')
  assert.equal(view.compactions[1].activityId, 'auto-ok')
  assert.equal(JSON.stringify(view).includes('SECRET_RAW_SUMMARY_OUTPUT_MUST_NOT_LEAK_AUTO'), false)
})

test('snapshots, metrics, display text and private provider fields stay bounded and never leak', () => {
  const { state, view } = syntheticWorkflow()
  const serialized = JSON.stringify(state) + JSON.stringify(view)
  for (const secret of [SECRET_RAW_OUTPUT, SECRET_REASONING, SECRET_CANDIDATE, SECRET_PROVIDER_ERROR]) {
    assert.equal(serialized.includes(secret), false)
  }
  assert.equal(JSON.stringify(view).includes('rawOutput'), false)
  assert.equal(JSON.stringify(view).includes('candidate'), false)
  assert.equal(view.surface.some(node => node.text.includes('SECRET_')), false)
})

test('unrelated events keep the comparison state identical', () => {
  const { state } = syntheticWorkflow()
  const next = applyCompareEvent(state, { seq: 999, type: 'turn/start', time: BASE + 120_000, data: { turn: 9 } })
  assert.equal(next, state)
})

function appendCompactions(count) {
  let seq = 0
  let state = initialCompareState()
  const push = event => {
    state = applyCompareEvent(state, event)
    return event
  }
  push(appended(++seq, 'system/message', {
    message: { role: 'system', content: [{ type: 'text', text: 'synthetic system for retention tests' }] },
  }, BASE))
  const times = []
  for (let turn = 1; turn <= count; turn += 1) {
    const userSeq = ++seq
    push(appended(userSeq, 'user/message', {
      role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `retention question ${turn}` }],
    }, BASE + turn * 100))
    push({ seq: ++seq, type: 'compaction/start', time: BASE + turn * 100 + 10, data: { compactionId: `r${turn}`, turn } })
    const summaryText = `retention checkpoint ${turn}`
    push({
      seq: ++seq, type: 'compaction/summary', time: BASE + turn * 100 + 11,
      data: {
        compactionId: `r${turn}`, shadowedSeqs: [userSeq], shadowedTokenCount: 17,
        provider: 'retention-provider', model: 'retention-model',
        summary: [{ type: 'text', text: summaryText }],
      },
    })
    const replacementSeq = ++seq
    push({
      seq: replacementSeq, type: 'user/message', time: BASE + turn * 100 + 12,
      surfaceOp: { op: 'replace', startSeq: userSeq, endSeq: userSeq },
      data: {
        role: 'user', source: { kind: 'compact-checkpoint', compactionId: `r${turn}` },
        content: [{ type: 'text', text: summaryText }],
      },
    })
    push({ seq: ++seq, type: 'compaction/end', time: BASE + turn * 100 + 20, data: { compactionId: `r${turn}` } })
    times.push({ turn, userSeq, replacementSeq })
  }
  return { state, view: compareView(state), times }
}

test('full before/after node detail is retained for the latest four commits while older aggregates survive', () => {
  const { state, view, times } = appendCompactions(6)
  assert.equal(view.totalCompactions, 6)
  assert.equal(view.compactions.length, 6)
  assert.equal(view.omittedCompactions, 0)
  assert.equal(COMPARE_FULL_SNAPSHOT_LIMIT, 4)
  for (const [index, record] of view.compactions.entries()) {
    const hasDetail = index >= 6 - COMPARE_FULL_SNAPSHOT_LIMIT
    assert.equal(Array.isArray(record.before), hasDetail)
    assert.equal(Array.isArray(record.after), hasDetail)
    assert.ok(record.beforeMetrics.nodes >= 2)
    assert.ok(record.beforeMetrics.tokens > 0)
    assert.ok(record.afterMetrics.tokens > 0)
    assert.equal(record.activityId, null)
    assert.equal(record.id, index + 1)
  }
  assert.equal(view.compactions[0].beforeMetrics.nodes, 2)
  assert.equal(view.compactions[0].afterMetrics.nodes, 2)
  assert.equal(view.compactions[0].afterMetrics.byCategory.checkpoint.nodes, 1)
  assert.equal(view.compactions[0].beforeMetrics.chars, 'synthetic system for retention tests'.length + `retention question 1`.length)
  assert.equal(view.compactions[5].beforeMetrics.nodes, 7)
  assert.equal(view.compactions[5].afterMetrics.nodes, 7)
  assert.equal(view.compactions[5].before.at(-1).seq, times[5].userSeq)
  assert.equal(view.compactions[5].after.at(-1).seq, times[5].replacementSeq)
  assert.deepEqual(view.surface.map(node => node.category), ['system', ...Array(6).fill('checkpoint')])
  assert.equal(compareStateSchema.safeParse(state).success, true)
  assert.equal(compareViewSchema.safeParse(view).success, true)
})

test('compaction and activity histories enforce their bounds and report omitted totals', () => {
  const committed = appendCompactions(COMPARE_COMPACTION_HISTORY_LIMIT + 3)
  assert.equal(committed.view.totalCompactions, COMPARE_COMPACTION_HISTORY_LIMIT + 3)
  assert.equal(committed.view.compactions.length, COMPARE_COMPACTION_HISTORY_LIMIT)
  assert.equal(committed.view.omittedCompactions, 3)
  assert.equal(committed.view.compactions[0].id, 4)
  assert.equal(committed.view.compactions.slice(0, -COMPARE_FULL_SNAPSHOT_LIMIT)
    .every(record => record.before === null && record.after === null), true)
  assert.equal(committed.view.compactions.slice(-COMPARE_FULL_SNAPSHOT_LIMIT)
    .every(record => Array.isArray(record.before) && Array.isArray(record.after)), true)
  assert.equal(committed.view.compactions.every(record => record.beforeMetrics.nodes > 0), true)
  assert.equal(compareStateSchema.safeParse(committed.state).success, true)
  assert.equal(compareViewSchema.safeParse(committed.view).success, true)

  let active = initialCompareState()
  for (let index = 1; index <= COMPARE_ACTIVITY_HISTORY_LIMIT + 2; index += 1) {
    active = applyCompareEvent(active, sidebarActivity(index + 1, BASE + index, {
      attemptId: `activity-${index}`, mode: 'manual', turn: null, state: 'running',
      elapsedMs: 0, startedAtMs: BASE + index,
    }))
  }
  const activeView = compareView(active)
  assert.equal(activeView.totalActivities, COMPARE_ACTIVITY_HISTORY_LIMIT + 2)
  assert.equal(activeView.activities.length, COMPARE_ACTIVITY_HISTORY_LIMIT)
  assert.equal(activeView.omittedActivities, 2)
  assert.equal(activeView.activities[0].id, 'activity-3')
  assert.equal(compareStateSchema.safeParse(active).success, true)
  assert.equal(compareViewSchema.safeParse(activeView).success, true)
})
