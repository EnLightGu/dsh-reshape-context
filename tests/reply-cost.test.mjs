import test from 'node:test'
import assert from 'node:assert/strict'
import { costRecorder } from '../lib/reply-cost.js'
import { costReport } from '../scripts/cost-report.mjs'

test('report deduplicates calls and commits, accounts cache separately and never logs private fields', async () => {
  const lines = []
  const ctx = { logger: { info: line => lines.push(line.slice('reshape-cost '.length)) } }
  const bill = costRecorder(ctx, 'a')
  bill.call('extract', { inputTokens: 30, outputTokens: 4, cacheReadTokens: 8, cacheWriteTokens: 5,
    totalTokens: 47, reasoningTokens: 3, rawOutput: 'SECRET' })
  bill.call('merge', { inputTokens: 12, outputTokens: 2 })
  bill.call('summary')
  bill.call('repair', { inputTokens: -1, outputTokens: 2 })
  bill.committed(150, 50)
  costRecorder(ctx, 'b').call('summary', { inputTokens: 1, outputTokens: 3 })
  assert.doesNotMatch(lines.join(''), /SECRET|rawOutput|reasoningTokens/)
  const result = await costReport([...lines, ...lines, '{', '{"event":"attempt"}'])
  assert.deepEqual(result, {
    calls: 5, stages: { extract: 1, merge: 1, summary: 2, repair: 1 },
    missingUsage: 2, knownUsage: { inputTokens: 43, outputTokens: 9, cacheReadTokens: 8, cacheWriteTokens: 5 },
    reportedTotalCalls: 1, reportedTotals: 47, commits: 1,
    estimatedBefore: 150, estimatedAfter: 50, estimatedSaved: 100, reductionPercent: 66.67, malformed: 1,
  })
})

test('a missing usage receipt never appears as a free call or a successful commit', async () => {
  const lines = []
  costRecorder({ logger: { info: s => lines.push(s.slice('reshape-cost '.length)) } }, 'c').call('summary')
  const report = await costReport(lines)
  assert.equal(report.calls, 1)
  assert.equal(report.missingUsage, 1)
  assert.equal(report.knownUsage, null)
  assert.equal(report.reportedTotals, null)
  assert.equal(report.commits, 0)
  assert.equal(report.reductionPercent, null)
})
