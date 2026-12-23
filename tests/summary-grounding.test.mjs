import { test } from 'node:test'
import assert from 'node:assert/strict'
import { auditSummaryGrounding, collectSummaryGrounding, formatSummaryGroundingReference } from '../lib/summary-grounding.js'

function checkpoint(overrides = {}) {
  return {
    version: 1, goal: 'grounding fixture', status: 'completed', constraints: [], changes: [], decisions: [],
    facts: [], verification: [], blockers: [], nextSteps: [], openQuestions: [], ...overrides,
  }
}

function visibleFixture() {
  return [
    { role: 'system', content: [{ type: 'text', text: 'layout_widget.py AttributeError pytest' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '检查 topology_widget.py 和 docs/HomeAIco-三层终端-实机预览.png' }] },
    { role: 'user', source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: '旧摘要提到 layout_widget.py、AttributeError 和 pytest' }] },
    { role: 'assistant', source: { kind: 'assistant' }, content: [
      { type: 'reasoning', text: '我猜 layout_widget.py 发生了 AttributeError，应该用 pytest。' },
      { type: 'text', text: '已完成 layout_widget.py 修复，AttributeError 消失，pytest 通过。' },
    ] },
    // A read-like result before any mutation establishes that the PNG already existed.
    { role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: 'docs/HomeAIco-三层终端-实机预览.png  141200 bytes\nSyntaxError: unterminated string literal' }] },
    { role: 'assistant', source: { kind: 'assistant' }, content: [
      { type: 'tool-call', id: 'c1', name: 'pwsh', arguments: 'conda run --no-capture-output -n py310qt6 python -B scripts/test_homeaico.py' },
      { type: 'tool-call', id: 'c2', name: 'pwsh', arguments: 'grab().save("docs/HomeAIco-三层终端-实机预览.png")' },
      { type: 'tool-call', id: 'c3', name: 'write', arguments: '{"file_path":"app/new_artifact.py"}' },
      { type: 'tool-call', id: 'c4', name: 'apply_patch', arguments: '*** Update File: app/tools/homeaico/topology_widget.py' },
    ] },
    { role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: 'Ran 50 tests in 5.1s\nOK\nCreated file app/new_artifact.py' }] },
  ]
}

test('grounding inventory excludes system, hidden reasoning, assistant self-report and old checkpoints', () => {
  const evidence = collectSummaryGrounding(visibleFixture())
  const names = new Set([...evidence.fileSpellings.keys()].map(path => path.split('/').at(-1)))
  assert.ok(names.has('topology_widget.py'))
  assert.ok(names.has('homeaico-三层终端-实机预览.png'), 'normalized inventory keys are case-folded')
  assert.ok(names.has('new_artifact.py'))
  assert.ok(!names.has('layout_widget.py'))
  assert.deepEqual([...evidence.observedRunners], [])
  assert.deepEqual([...evidence.observedErrors].sort(), ['SyntaxError'])
  const reference = formatSummaryGroundingReference(evidence)
  assert.ok(reference.includes('topology_widget.py'))
  assert.ok(reference.includes('SyntaxError'))
  assert.ok(reference.includes('Test runner names actually present in tool-call arguments: (none observed'))
  assert.ok(!reference.includes('layout_widget.py'))
  assert.ok(!reference.includes('AttributeError'))
})

test('grounding audit catches the observed four failure classes with exact JSON paths', () => {
  const evidence = collectSummaryGrounding(visibleFixture())
  const bad = checkpoint({
    changes: [{ path: 'SA/docs/HomeAIco-三层终端-实机预览.png', state: 'created', note: '生成预览' }],
    facts: [
      { claim: '修复了 layout_widget.py', source: '工具输出' },
      { claim: '修复了 AttributeError', source: '工具输出' },
    ],
    verification: [{ command: 'pytest SA/scripts/test_homeaico.py', status: 'passed', note: '50 passed' }],
  })
  const issues = auditSummaryGrounding(bad, evidence)
  assert.equal(issues.length, 4)
  assert.deepEqual(new Set(issues.map(issue => issue.path)), new Set([
    '$.facts[0].claim', '$.facts[1].claim', '$.verification[0].command', '$.changes[0].state',
  ]))
  assert.ok(issues.some(issue => issue.message.includes('layout_widget.py')))
  assert.ok(issues.some(issue => issue.message.includes('AttributeError')))
  assert.ok(issues.some(issue => issue.message.includes('pytest')))
  assert.ok(issues.some(issue => issue.message.includes('已有路径被覆盖/更新只能写 changed')))
})

test('observed exception classes, new paths and actual runner mentions remain allowed', () => {
  const evidence = collectSummaryGrounding(visibleFixture())
  const good = checkpoint({
    changes: [
      { path: 'SA/docs/HomeAIco-三层终端-实机预览.png', state: 'changed', note: '覆盖已有文件' },
      { path: 'app/new_artifact.py', state: 'created', note: '新建测试工具产物' },
      { path: 'app/tools/homeaico/topology_widget.py', state: 'changed', note: '修改节点绘制' },
    ],
    facts: [{ claim: '工具输出观察到 SyntaxError，随后测试通过', source: '工具结果' }],
    verification: [{ status: 'passed', note: '脚本内 Python 测试 50 项通过' }],
  })
  assert.deepEqual(auditSummaryGrounding(good, evidence), [])
  // Plans/quotas may name a requested tool or a future path without claiming it was used or observed.
  assert.deepEqual(auditSummaryGrounding(checkpoint({
    goal: '若用户以后要求 pytest，再评估 layout_widget.py',
    constraints: ['不要把 AttributeError 当成已验证事实'],
    nextSteps: ['计划补跑 pytest，并新建 planned_file.py'],
  }), evidence), [])

  const withActualRunner = visibleFixture()
  withActualRunner.push({ role: 'assistant', source: { kind: 'assistant' }, content: [
    { type: 'tool-call', id: 'c9', name: 'pwsh', arguments: 'pytest SA/scripts/test_homeaico_topology.py' },
  ] })
  const runnerEvidence = collectSummaryGrounding(withActualRunner)
  assert.ok(runnerEvidence.observedRunners.has('pytest'))
  assert.deepEqual(auditSummaryGrounding(checkpoint({
    verification: [{ command: 'pytest SA/scripts/test_homeaico_topology.py', status: 'passed', note: '31 passed' }],
  }), runnerEvidence), [])
})

test('Windows launcher suffixes map to the stable runner labels used by checkpoints', () => {
  const cases = [
    ['npm.cmd test', 'npm test'],
    ['npm.cmd run test -- --runInBand', 'npm test'],
    ['pnpm.cmd run test', 'pnpm test'],
    ['yarn.cmd test', 'yarn test'],
    ['cargo.exe test --workspace', 'cargo test'],
    ['go.exe test ./...', 'go test'],
    ['dotnet.exe test', 'dotnet test'],
  ]
  for (const [observedCommand, normalizedRunner] of cases) {
    const evidence = collectSummaryGrounding([{
      role: 'assistant',
      source: { kind: 'assistant' },
      content: [{ type: 'tool-call', id: 'w1', name: 'pwsh', arguments: observedCommand }],
    }])
    assert.ok(evidence.observedRunners.has(normalizedRunner), `${observedCommand} should map to ${normalizedRunner}`)
    assert.deepEqual(auditSummaryGrounding(checkpoint({
      verification: [{ command: normalizedRunner, status: 'passed', note: '实际通过的验证' }],
    }), evidence), [], `${normalizedRunner} must not be reported as an invented runner`)
  }
})
