import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { Config, readConfigValue, resolveConfig } from '../lib/config.js'
import { snapshotFromConfig } from '../lib/control.js'
import {
  PROMPT_BASELINES,
  PROMPT_CATALOG_SCHEMA,
  PROMPT_REPAIR_TEMPLATE_RAW_OUTPUT,
  buildPromptCatalog,
} from '../lib/prompt-admin.js'
import {
  REPLY_STAGE_EXTRACTION_PROMPT,
  REPLY_SUMMARY_PROMPT,
  buildReplySummaryRepairPrompt,
} from '../lib/reply-checkpoint.js'
import {
  PROMPT_DIRECTIVE_FIELDS,
  PROMPT_DIRECTIVE_MAX_CHARS,
  PROMPT_LAYERS,
  normalizePromptDirective,
  promptDirectiveProblem,
  renderPromptDirective,
  validatePromptDirective,
  withPromptDirective,
} from '../lib/prompt-overrides.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const clientSource = readFileSync(join(root, 'lib', 'client.js'), 'utf8')

function clientTesting() {
  let entry
  const window = { __ModuleLoader__: { load(record) { entry = record } } }
  vm.runInNewContext(clientSource, { window })
  assert.ok(entry)
  const reactStub = {
    createElement() {},
    useState(value) { return [value, () => {}] },
    useRef(value) { return { current: value } },
    useEffect() {},
    useId() { return ':r0:' },
  }
  return entry.factory(() => reactStub).__testing
}

test('the prompt catalog exposes exactly three safe baselines and bounded empty defaults', () => {
  const catalog = buildPromptCatalog()
  assert.equal(catalog.schema, PROMPT_CATALOG_SCHEMA)
  assert.equal(catalog.version, 1)
  assert.equal(catalog.directiveMaxChars, 4000)
  assert.deepEqual(catalog.layers.map(layer => layer.id), ['structured', 'repair', 'fallback'])
  assert.deepEqual(catalog.layers.map(layer => layer.field), [
    'structuredPromptExtra', 'repairPromptExtra', 'fallbackPromptExtra',
  ])
  for (const layer of catalog.layers) {
    assert.equal(layer.baseline, PROMPT_BASELINES[layer.id])
    assert.equal(layer.directive, '')
    assert.equal(layer.effective, layer.baseline)
    assert.equal(layer.baselineChars, layer.baseline.length)
    assert.equal(layer.effectiveChars, layer.baselineChars)
    assert.equal(layer.directiveChars, 0)
    assert.equal(layer.custom, false)
    assert.ok(layer.baselineChars > 500)
    assert.equal(layer.baseline.includes('【用户自定义优化指令'), false)
  }
  assert.equal(PROMPT_BASELINES.structured, REPLY_SUMMARY_PROMPT)
  assert.ok(PROMPT_BASELINES.structured.includes('TurnCheckpointV1') === false)
  assert.ok(PROMPT_BASELINES.structured.includes('【保留与取舍】'))
  assert.ok(PROMPT_BASELINES.structured.includes('工具证据'))
  assert.equal(
    PROMPT_BASELINES.repair,
    buildReplySummaryRepairPrompt(PROMPT_REPAIR_TEMPLATE_RAW_OUTPUT, []),
  )
  assert.ok(PROMPT_BASELINES.repair.includes(PROMPT_REPAIR_TEMPLATE_RAW_OUTPUT))
  assert.ok(PROMPT_BASELINES.repair.includes('【校验问题摘要】'))
  assert.equal(PROMPT_BASELINES.fallback, REPLY_STAGE_EXTRACTION_PROMPT)
  assert.ok(PROMPT_BASELINES.fallback.startsWith('You are a faithful answer-compression assistant'))
})

test('directives normalize to canonical text and reject oversized or control-character input', () => {
  assert.equal(normalizePromptDirective('  a\r\nb\rc  \n'), 'a\nb\nc')
  assert.equal(validatePromptDirective(undefined), '')
  assert.equal(validatePromptDirective(' \r\n '), '')
  assert.equal(validatePromptDirective('  第一行\r\n\t第二行  '), '第一行\n\t第二行')
  assert.equal(promptDirectiveProblem('x'.repeat(PROMPT_DIRECTIVE_MAX_CHARS)), null)
  assert.equal(promptDirectiveProblem('x'.repeat(PROMPT_DIRECTIVE_MAX_CHARS + 1)), 'length')
  assert.equal(promptDirectiveProblem('ok\u0000bad'), 'control')
  assert.equal(promptDirectiveProblem('ok\u007fbad'), 'control')
  assert.throws(() => validatePromptDirective('x'.repeat(4001)), /at most 4000 characters/)
  assert.throws(() => validatePromptDirective('bad\u0001'), /control characters/)
  assert.throws(() => validatePromptDirective({}), /must be strings/)
  assert.deepEqual([...PROMPT_LAYERS], ['structured', 'repair', 'fallback'])
  assert.deepEqual({ ...PROMPT_DIRECTIVE_FIELDS }, {
    structured: 'structuredPromptExtra', repair: 'repairPromptExtra', fallback: 'fallbackPromptExtra',
  })
})

test('rendered guidance explicitly preserves the hard contract and inserts at the repair boundary', () => {
  const directive = '  Keep precise validation commands; never infer a pass from reading code.  '
  const block = renderPromptDirective(directive)
  assert.ok(block.startsWith('\n\n【用户自定义优化指令（仅用于调整表达与取舍）】\n'))
  assert.ok(block.includes('只在不改变上述字段表、证据规则、本轮范围、长度/数量上限和 JSON 格式的前提下遵循'))
  assert.ok(block.includes('若与固定规则有任何冲突，固定规则优先'))
  assert.ok(block.includes(directive.trim()))
  assert.ok(block.includes('不改变固定规则、校验合同或证据要求'))
  assert.equal(block.includes('\r'), false)
  assert.equal(renderPromptDirective('  \n '), '')
  assert.equal(withPromptDirective('structured', 'BASE', ''), 'BASE')
  assert.equal(withPromptDirective('structured', 'BASE', directive), 'BASE' + block)
  const repairBase = 'RULES\n\n【校验问题摘要】\nISSUES\n\n【原输出】'
  const inserted = withPromptDirective('repair', repairBase, directive)
  assert.equal(inserted, 'RULES' + block + '\n\n【校验问题摘要】\nISSUES\n\n【原输出】')
  assert.ok(inserted.indexOf('冲突，固定规则优先') < inserted.indexOf('【校验问题摘要】'))
})

test('new directive fields are volatile, bounded live config and preserve resolved defaults', () => {
  const json = Config.toJSON()
  assert.deepEqual({ ...Config }.toJSON(), json,
    'the loader may clone static Config by spreading enumerable properties')
  const rootNode = json.refs[json.uid].dict
  for (const name of ['structuredPromptExtra', 'repairPromptExtra', 'fallbackPromptExtra']) {
    assert.equal(json.refs[rootNode[name]].meta.volatile, true, `${name} must update live without restart`)
    assert.equal(json.refs[rootNode[name]].type, 'string',
      'the settings-form wire schema must use a standard node the DSH client can rehydrate')
    assert.equal(json.refs[rootNode[name]].meta.max, PROMPT_DIRECTIVE_MAX_CHARS)
    assert.equal(Object.values(json.refs).some(node => node.type === 'transform'), false)
    const child = Config.dict[name].toJSON()
    assert.equal(child.refs[child.uid].type, 'string',
      'DSH serializes each volatile child separately when building its settings form')
    assert.equal(child.refs[child.uid].meta.max, PROMPT_DIRECTIVE_MAX_CHARS)
    assert.equal(Object.values(child.refs).some(node => node.type === 'transform'), false)
  }
  const built = Config({})
  for (const name of ['structuredPromptExtra', 'repairPromptExtra', 'fallbackPromptExtra']) {
    assert.equal(built[name].get(), '')
  }
  const config = {
    structuredPromptExtra: { get: () => '  STRUCT\r\nRULE  ' },
    repairPromptExtra: { get: () => 'REPAIR' },
    fallbackPromptExtra: { get: () => '' },
  }
  const resolved = resolveConfig(config)
  assert.equal(resolved.structuredPromptExtra, 'STRUCT\nRULE')
  assert.equal(resolved.repairPromptExtra, 'REPAIR')
  assert.equal(resolved.fallbackPromptExtra, '')
  assert.equal(snapshotFromConfig(config).structuredPromptExtra, '  STRUCT\r\nRULE  ', 'snapshot reads live raw value; prompt composition canonicalizes it')
  assert.throws(() => resolveConfig({ structuredPromptExtra: 'x'.repeat(4001) }), /at most 4000 characters/)
  assert.throws(() => resolveConfig({ repairPromptExtra: 'bad\u0000' }), /control characters/)
  assert.throws(() => resolveConfig({ fallbackPromptExtra: 42 }), /must be strings/)
  assert.throws(() => Config({ structuredPromptExtra: 'x'.repeat(4001) }))
  assert.equal(readConfigValue(config.repairPromptExtra, ''), 'REPAIR')
})

test('Config and resolveConfig validate the same canonical prompt value at the 4000 boundary', () => {
  const atLimit = 'a'.repeat(PROMPT_DIRECTIVE_MAX_CHARS)
  const rawAtLimit = atLimit + ' \r\n'

  // Regression: the schema previously measured the raw value (4004) before
  // trimming/canonicalizing and rejected a value both canonicalizers accept.
  const built = Config({ structuredPromptExtra: rawAtLimit })
  assert.equal(built.structuredPromptExtra.get(), atLimit)
  assert.equal(resolveConfig({ structuredPromptExtra: rawAtLimit }).structuredPromptExtra, atLimit)

  assert.throws(
    () => Config({ structuredPromptExtra: atLimit + 'a' }),
    /at most 4000 characters/,
  )
  assert.throws(
    () => Config({ repairPromptExtra: 'bad\u0000' }),
    /control characters/,
  )
  assert.throws(() => Config({ fallbackPromptExtra: 42 }))
})

test('configured catalog layers append only their own normalized directive and never alter baselines', () => {
  const values = {
    structuredPromptExtra: '  STRUCTURED DIRECTION\r\nSecond line  ',
    repairPromptExtra: 'REPAIR DIRECTION',
    fallbackPromptExtra: 'FALLBACK DIRECTION',
  }
  const before = Object.fromEntries(PROMPT_LAYERS.map(layer => [layer, PROMPT_BASELINES[layer]]))
  const catalog = buildPromptCatalog(values)
  for (const layer of catalog.layers) {
    const value = values[layer.field]
    const normalized = normalizePromptDirective(value)
    assert.equal(layer.directive, normalized)
    assert.equal(layer.custom, true)
    assert.equal(layer.directiveChars, normalized.length)
    assert.equal(layer.effective, withPromptDirective(layer.id, layer.baseline, value))
    assert.equal(layer.effectiveChars, layer.effective.length)
    if (layer.id !== 'repair') assert.ok(layer.effective.startsWith(layer.baseline))
    assert.ok(layer.effective.includes(normalized))
    for (const other of catalog.layers) {
      if (other.id !== layer.id) assert.equal(layer.effective.includes(other.directive), false)
    }
    assert.equal(PROMPT_BASELINES[layer.id], before[layer.id], 'catalog composition must not mutate a baseline')
  }
  const repair = catalog.layers[1]
  assert.ok(repair.effective.indexOf('REPAIR DIRECTION') < repair.effective.indexOf('【校验问题摘要】'))
})

test('embedded browser baselines and prompt composition exactly match the host catalog', () => {
  const client = clientTesting()
  assert.equal(client.PROMPT_DIRECTIVE_MAX_CHARS, PROMPT_DIRECTIVE_MAX_CHARS)
  assert.deepEqual({ ...client.PROMPT_LAYER_FIELDS }, { ...PROMPT_DIRECTIVE_FIELDS })
  for (const layer of PROMPT_LAYERS) {
    assert.equal(client.PROMPT_BASELINES[layer], PROMPT_BASELINES[layer], `${layer} embedded baseline drifted`)
  }
  const values = {
    structured: '  STRUCTURED 浏览器同步\u0000?',
    repair: 'REPAIR 浏览器同步\r\n第二行',
    fallback: 'FALLBACK 浏览器同步',
  }
  for (const layer of PROMPT_LAYERS) {
    const value = values[layer]
    assert.equal(client.normalizePromptDirective(value), normalizePromptDirective(value))
    assert.equal(client.promptDirectiveProblem(value), promptDirectiveProblem(value))
    const safeValue = layer === 'structured' ? 'STRUCTURED 浏览器同步' : value
    assert.equal(client.promptDirectiveBlock(safeValue), renderPromptDirective(safeValue))
    const catalog = buildPromptCatalog({ [PROMPT_DIRECTIVE_FIELDS[layer]]: safeValue })
    const entry = catalog.layers.find(entry => entry.id === layer)
    assert.equal(client.promptEffectiveText(layer, safeValue), entry.effective)
  }
  for (const layer of PROMPT_LAYERS) {
    assert.equal(client.promptEffectiveText(layer, ' \r\n '), PROMPT_BASELINES[layer])
  }
})
