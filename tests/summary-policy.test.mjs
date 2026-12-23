import { test } from 'node:test'
import assert from 'node:assert/strict'

import { resolveConfig } from '../lib/config.js'
import {
  ADAPTIVE_OUTPUT_FLOOR_TOKENS,
  COMPRESSION_PROFILES,
  buildCompressionGuidance,
  planSummaryBudget,
} from '../lib/summary-policy.js'

const auto = (sourceTokens, overrides = {}) => planSummaryBudget(sourceTokens, {
  summaryBudgetMode: 'auto',
  compressionLevel: 'balanced',
  maxOutputTokens: 8192,
  ...overrides,
})

test('budget defaults are auto and balanced, while explicit fixed values remain available', () => {
  const defaults = resolveConfig()
  assert.equal(defaults.summaryBudgetMode, 'auto')
  assert.equal(defaults.compressionLevel, 'balanced')
  assert.equal(defaults.maxOutputTokens, 8192)
  assert.equal(planSummaryBudget(1000, defaults).effectiveMaxOutputTokens, ADAPTIVE_OUTPUT_FLOOR_TOKENS)
  assert.equal(planSummaryBudget(1000, { ...defaults, summaryBudgetMode: 'fixed' }).effectiveMaxOutputTokens, 8192)
})

test('auto mode grows monotonically with source size and saturates at both floor and ceiling', () => {
  const cases = [
    [0, 3072],
    [1000, 3072],
    [12288, 3072],
    [12289, 3073],
    [16000, 4000],
    [16384, 4096],
    [24576, 6144],
    [32768, 8192],
    [164000, 8192],
  ]
  for (const [source, expected] of cases) {
    const plan = auto(source)
    assert.equal(plan.effectiveMaxOutputTokens, expected, `source=${source}`)
    assert.equal(plan.budgetMode, 'auto')
    assert.equal(plan.sourceTokens, source)
    assert.equal(plan.configuredMaxOutputTokens, 8192)
  }
  const middle = cases.map(([source]) => auto(source).effectiveMaxOutputTokens)
  for (let i = 1; i < middle.length; i += 1) assert.ok(middle[i] >= middle[i - 1])
})

test('the configured ceiling is always hard, including below the automatic floor', () => {
  for (const ceiling of [256, 1024, 4096]) {
    for (const source of [10, 10000, 164000]) {
      const plan = auto(source, { maxOutputTokens: ceiling })
      assert.ok(plan.effectiveMaxOutputTokens <= ceiling)
      assert.equal(plan.configuredMaxOutputTokens, ceiling)
    }
  }
  assert.equal(auto(164000, { maxOutputTokens: 4096 }).effectiveMaxOutputTokens, 4096)
  assert.equal(auto(10, { maxOutputTokens: 256 }).effectiveMaxOutputTokens, 256)
  assert.equal(auto(10000, { maxOutputTokens: 4096 }).effectiveMaxOutputTokens, 3072)
})

test('fixed mode sends exactly the configured value for every source size', () => {
  for (const source of [0, 10, 1000, 16000, 164000]) {
    const plan = auto(source, { summaryBudgetMode: 'fixed', maxOutputTokens: 1600 })
    assert.equal(plan.effectiveMaxOutputTokens, 1600)
    assert.equal(plan.budgetMode, 'fixed')
  }
})

test('compression levels produce ordered soft targets and cap large sources', () => {
  assert.deepEqual(['light', 'balanced', 'deep'].map(level => auto(500, { compressionLevel: level }).targetTokens), [125, 96, 64])
  assert.deepEqual(['light', 'balanced', 'deep'].map(level => auto(1000, { compressionLevel: level }).targetTokens), [250, 150, 80])
  assert.deepEqual(['light', 'balanced', 'deep'].map(level => auto(10000, { compressionLevel: level }).targetTokens), [2048, 1500, 768])
  assert.deepEqual(['light', 'balanced', 'deep'].map(level => auto(100000, { compressionLevel: level }).targetTokens), [2048, 1536, 768])
  assert.deepEqual(['light', 'balanced', 'deep'].map(level => auto(100, { compressionLevel: level }).targetTokens), [60, 60, 60],
    'a tiny source is never asked to expand beyond 60% of itself')
  for (const level of ['light', 'balanced', 'deep']) {
    const plan = auto(10000, { compressionLevel: level })
    assert.equal(plan.targetTokens, COMPRESSION_PROFILES[level].targetRatio * 10000 > COMPRESSION_PROFILES[level].maxTargetTokens
      ? COMPRESSION_PROFILES[level].maxTargetTokens
      : Math.round(plan.sourceTokens * COMPRESSION_PROFILES[level].targetRatio))
    assert.ok(plan.targetTokens <= plan.effectiveMaxOutputTokens)
  }
  const tinyCeiling = auto(100000, { maxOutputTokens: 256 })
  assert.equal(tinyCeiling.targetTokens, 256)
  assert.ok(tinyCeiling.targetTokens <= tinyCeiling.effectiveMaxOutputTokens)
})

test('compression guidance is distinct, numeric, local, and leaves schema rules intact', () => {
  const prompts = ['light', 'balanced', 'deep'].map(level => buildCompressionGuidance(auto(10000, { compressionLevel: level })))
  assert.equal(new Set(prompts).size, 3)
  assert.match(prompts[0], /轻度（保留细节）/)
  assert.match(prompts[1], /均衡/)
  assert.match(prompts[2], /极简（更强压缩）/)
  assert.match(prompts[0], /2048 tokens/)
  assert.match(prompts[1], /1500 tokens/)
  assert.match(prompts[2], /768 tokens/)
  for (const prompt of prompts) {
    assert.match(prompt, /本轮待压缩原文约 10000 tokens/)
    assert.match(prompt, /软目标/)
    assert.match(prompt, /字段表、证据规则、长度\/数量硬上限和严格 JSON 校验全部保持有效/)
    assert.match(prompt, /不是新增的格式字段/)
  }
})

test('invalid policy inputs fail loudly instead of silently selecting a level', () => {
  assert.throws(() => auto(1000, { summaryBudgetMode: 'sometimes' }), /summaryBudgetMode/)
  assert.throws(() => auto(1000, { compressionLevel: 'ultra' }), /compressionLevel/)
  assert.throws(() => auto(1000, { maxOutputTokens: 0 }), /maxOutputTokens/)
  assert.throws(() => auto(1000, { maxOutputTokens: 1.5 }), /maxOutputTokens/)
})
