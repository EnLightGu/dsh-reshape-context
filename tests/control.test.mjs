import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  Config,
  DEFAULT_COMPRESSION_LEVEL,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_REPAIR_ATTEMPTS,
  DEFAULT_MAX_STAGED_CALLS,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_SUMMARY_BUDGET_MODE,
  readConfigValue,
  resolveConfig,
} from '../lib/config.js'
import { RESHAPE_CONTROL_SERVICE, snapshotFromConfig } from '../lib/control.js'

test('readConfigValue accepts plain values and live refs, with an undefined fallback', () => {
  assert.equal(readConfigValue(true, false), true)
  assert.equal(readConfigValue(undefined, 7), 7)
  assert.equal(readConfigValue({ get: () => 9 }, 7), 9)
  assert.equal(readConfigValue({ get: () => undefined }, 7), 7)
})

test('the eleven live control fields are volatile and only model routing stays a restart field', () => {
  const json = Config.toJSON()
  const root = json.refs[json.uid]
  const fields = root.dict
  for (const name of [
    'mode', 'enabled',
    'maxOutputTokens', 'maxRepairAttempts', 'timeoutMs', 'maxStagedCalls',
    'summaryBudgetMode', 'compressionLevel',
    'structuredPromptExtra', 'repairPromptExtra', 'fallbackPromptExtra',
  ]) {
    assert.equal(json.refs[fields[name]].meta.volatile, true, `${name} must be editable live`)
  }
  for (const name of ['summarizationProvider', 'summarizationModel', 'auto']) {
    assert.notEqual(json.refs[fields[name]].meta.volatile, true, `${name} must stay a restart field`)
  }
})

test('resolved defaults come from the schema-created volatile config', () => {
  const built = Config({})
  assert.equal(built.enabled.get(), true)
  assert.equal(built.maxOutputTokens.get(), DEFAULT_MAX_OUTPUT_TOKENS)
  assert.equal(built.summaryBudgetMode.get(), DEFAULT_SUMMARY_BUDGET_MODE)
  assert.equal(built.compressionLevel.get(), DEFAULT_COMPRESSION_LEVEL)
  assert.equal(built.structuredPromptExtra.get(), '')
  assert.equal(built.repairPromptExtra.get(), '')
  assert.equal(built.fallbackPromptExtra.get(), '')
  assert.equal(built.maxRepairAttempts.get(), DEFAULT_MAX_REPAIR_ATTEMPTS)
  assert.equal(built.timeoutMs.get(), DEFAULT_TIMEOUT_MS)
  assert.equal(built.maxStagedCalls.get(), DEFAULT_MAX_STAGED_CALLS)

  const resolved = resolveConfig(built)
  assert.equal(resolved.enabled, true)
  assert.equal(resolved.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS)
  assert.equal(resolved.summaryBudgetMode, 'auto')
  assert.equal(resolved.compressionLevel, 'balanced')
  assert.equal(resolved.maxRepairAttempts, DEFAULT_MAX_REPAIR_ATTEMPTS)
  assert.equal(resolved.timeoutMs, DEFAULT_TIMEOUT_MS)
  assert.equal(resolved.maxStagedCalls, DEFAULT_MAX_STAGED_CALLS)
})

test('resolveConfig and snapshotFromConfig read the current value of a live ref', () => {
  const current = {
    mode: 'manual',
    enabled: false,
    maxOutputTokens: 2048,
    summaryBudgetMode: 'fixed',
    compressionLevel: 'light',
    structuredPromptExtra: '先核对实际测试结果',
    repairPromptExtra: '',
    fallbackPromptExtra: '',
    maxRepairAttempts: 0,
    timeoutMs: 9000,
    maxStagedCalls: 9,
    summarizationProvider: 'strata',
    summarizationModel: 'qwen3.6-35b-a3b-ud-q4_k_xl',
  }
  const config = {
    mode: { get: () => current.mode },
    enabled: { get: () => current.enabled },
    maxOutputTokens: { get: () => current.maxOutputTokens },
    summaryBudgetMode: { get: () => current.summaryBudgetMode },
    compressionLevel: { get: () => current.compressionLevel },
    structuredPromptExtra: { get: () => current.structuredPromptExtra },
    repairPromptExtra: { get: () => current.repairPromptExtra },
    fallbackPromptExtra: { get: () => current.fallbackPromptExtra },
    maxRepairAttempts: { get: () => current.maxRepairAttempts },
    timeoutMs: { get: () => current.timeoutMs },
    maxStagedCalls: { get: () => current.maxStagedCalls },
    summarizationProvider: current.summarizationProvider,
    summarizationModel: current.summarizationModel,
  }
  assert.deepEqual(snapshotFromConfig(config), current)
  assert.equal(resolveConfig(config).maxOutputTokens, 2048)

  current.mode = 'auto'
  current.enabled = true
  current.maxOutputTokens = 512
  current.summaryBudgetMode = 'auto'
  current.compressionLevel = 'deep'
  current.maxStagedCalls = 7
  assert.equal(snapshotFromConfig(config).enabled, true)
  assert.equal(snapshotFromConfig(config).mode, 'auto')
  assert.equal(resolveConfig(config).maxOutputTokens, 512)
  assert.equal(snapshotFromConfig(config).summaryBudgetMode, 'auto')
  assert.equal(snapshotFromConfig(config).compressionLevel, 'deep')
  assert.equal(snapshotFromConfig(config).maxStagedCalls, 7)
  assert.equal(resolveConfig(config).maxStagedCalls, 7)
})

test('snapshotFromConfig falls back to all defaults and rejects bad live numbers via resolveConfig', () => {
  assert.deepEqual(snapshotFromConfig({}), {
    mode: 'auto',
    enabled: true,
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    summaryBudgetMode: DEFAULT_SUMMARY_BUDGET_MODE,
    compressionLevel: DEFAULT_COMPRESSION_LEVEL,
    structuredPromptExtra: '',
    repairPromptExtra: '',
    fallbackPromptExtra: '',
    maxRepairAttempts: DEFAULT_MAX_REPAIR_ATTEMPTS,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxStagedCalls: DEFAULT_MAX_STAGED_CALLS,
    summarizationProvider: '',
    summarizationModel: '',
  })
  assert.throws(
    () => resolveConfig({ maxOutputTokens: { get: () => 12 } }),
    /maxOutputTokens/,
  )
  assert.throws(() => resolveConfig({ summaryBudgetMode: 'sometimes' }), /summaryBudgetMode/)
  assert.throws(() => resolveConfig({ compressionLevel: 'ultra' }), /compressionLevel/)
})

test('the shared snapshot carries the explicit summary route to follower and manual engines', () => {
  const host = snapshotFromConfig({
    mode: 'manual',
    summarizationProvider: 'strata',
    summarizationModel: 'qwen3.6-35b-a3b-ud-q4_k_xl',
  })
  // Mirrors a preset follower: its own config has no explicit route, and
  // currentConfig() overlays only the shared snapshot on top of it.
  const follower = { summarizationProvider: '', summarizationModel: '', mode: 'auto', enabled: true }
  const effective = { ...follower, ...host }
  assert.equal(effective.mode, 'manual')
  assert.equal(effective.summarizationProvider, 'strata')
  assert.equal(effective.summarizationModel, 'qwen3.6-35b-a3b-ud-q4_k_xl')
  assert.deepEqual(follower, { summarizationProvider: '', summarizationModel: '', mode: 'auto', enabled: true },
    'overlay must not mutate the follower instance config object')
})

test('the shared service name is stable', () => {
  assert.equal(RESHAPE_CONTROL_SERVICE, 'reshapeContextControl')
})

test('mode is authoritative; legacy enabled migrates to auto or manual and validates live values', () => {
  assert.deepEqual(
    [resolveConfig({}).mode, resolveConfig({ enabled: false }).mode, resolveConfig({ enabled: true }).mode],
    ['auto', 'manual', 'auto'],
  )
  assert.equal(resolveConfig({ mode: 'preview', enabled: true }).mode, 'preview')
  assert.equal(resolveConfig({ mode: 'preview', enabled: true }).enabled, false)
  assert.equal(resolveConfig({ mode: 'manual', enabled: true }).enabled, false)
  assert.equal(resolveConfig({ mode: 'auto', enabled: false }).enabled, true)
  const live = { mode: 'manual', enabled: false }
  const config = { mode: { get: () => live.mode }, enabled: { get: () => live.enabled } }
  assert.equal(snapshotFromConfig(config).mode, 'manual')
  live.mode = 'preview'
  assert.equal(snapshotFromConfig(config).mode, 'preview')
  assert.equal(snapshotFromConfig(config).enabled, false)
  live.mode = 'auto'
  assert.equal(snapshotFromConfig(config).enabled, true)
  assert.equal(Config({ mode: 'preview' }).mode.get(), 'preview')
  assert.throws(() => resolveConfig({ mode: 'sometimes' }), /mode must be one of auto, manual, preview/)
  assert.throws(() => snapshotFromConfig({ mode: 'sometimes' }), /mode must be one of/)
})
