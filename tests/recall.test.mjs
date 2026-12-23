import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import { ReshapeContextEngine } from '../lib/engine.js'
import {
  RECALL_INDEX_LIMIT,
  RECALL_QUERY_MAX_CHARS,
  RECALL_READ_CHARS,
  RECALL_SEARCH_LIMIT,
  RECALL_TOOL_NAME,
  buildRecallIndex,
  collectRecallableOriginals,
  createRecallTool,
  fullInspectorVisibleText,
  readRecall,
  renderRecallValue,
  searchRecall,
} from '../lib/index.js'

const SECRET_REASONING = 'SECRET_REASONING_MUST_NEVER_RETURN'
const SECRET_RAW_OUTPUT = 'SECRET_RAW_OUTPUT_MUST_NEVER_RETURN'
const FAILED_RAW_OUTPUT = 'FAILED_SUMMARY_RAW_OUTPUT_MUST_NOT_APPEAR'
const CHECKPOINT_TEXT = 'OLD_CHECKPOINT_SUMMARY_MUST_NOT_BE_RECALLED'

function event(seq, type, data, extra = {}) {
  return { seq, type, data, ...extra }
}

function append(seq, type, data) {
  return event(seq, type, data, { surfaceOp: 'append' })
}

function successfulFixture() {
  const events = [
    append(0, 'system/message', {
      role: 'system',
      content: [{ type: 'text', text: 'SYSTEM_PROMPT_MUST_NOT_BE_RECALLED' }],
    }),
    append(1, 'user/message', {
      role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: '用户原话：回滚开关为 recon_writer_freeze。' }],
    }),
    append(2, 'assistant/message', {
      message: {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: SECRET_REASONING },
          { type: 'text', text: 'Retry budget is 4. RETRY must be idempotent.' },
        ],
      },
    }),
    append(3, 'user/message', {
      role: 'user', source: { kind: 'runtime-context' },
      content: [{ type: 'text', text: 'path=/repo/recon_writer.ts\nconstraint=recon_writer_freeze recon_writer_freeze' }],
    }),
    append(4, 'tool/message', {
      role: 'tool', source: { kind: 'tool-result' },
      content: [{ type: 'text', text: 'tool exact output TOOL_EXACT_42' }],
    }),
    append(5, 'assistant/message', {
      message: {
        role: 'assistant',
        content: [{ type: 'reasoning', text: SECRET_REASONING + '_ONLY' }],
      },
    }),
    event(6, 'compaction/summary', {
      compactionId: 'compact-1', shadowedSeqs: [1, 2, 3, 4, 5, 999],
      shadowedTokenCount: 500, provider: 'strata', model: 'summary-model',
      rawOutput: [{ type: 'text', text: SECRET_RAW_OUTPUT }],
      summary: [{ type: 'text', text: CHECKPOINT_TEXT }],
    }),
    event(7, 'user/message', {
      role: 'user', source: { kind: 'compact-checkpoint', compactionId: 'compact-1' },
      content: [{ type: 'text', text: CHECKPOINT_TEXT }],
    }, { surfaceOp: { op: 'replace', startSeq: 1, endSeq: 5 }, sourceEventSeqs: [6, 1, 2, 3, 4, 5] }),
    append(8, 'user/message', {
      role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: 'CURRENT_VISIBLE_AFTER_CHECKPOINT' }],
    }),
    event(9, 'compaction/summary', {
      compactionId: 'failed-1', shadowedSeqs: [8], shadowedTokenCount: 30,
      provider: 'strata', model: 'summary-model',
      rawOutput: [{ type: 'text', text: FAILED_RAW_OUTPUT }],
    }),
    event(10, 'compaction/end', { compactionId: 'failed-1', status: 'error' }),
    // A plain system refresh is not a summary handshake and must not make its
    // replaced nodes recallable merely because it has a replace operation.
    event(11, 'user/message', {
      role: 'user', source: { kind: 'compact-checkpoint', compactionId: 'not-a-summary' },
      content: [{ type: 'text', text: 'plain checkpoint-like replacement' }],
    }, { surfaceOp: { op: 'replace', startSeq: 8, endSeq: 8 } }),
  ]
  return { events, currentSurface: [0, 7, 11] }
}

test('recall collects only originals hidden by a committed summary→checkpoint replace', () => {
  const { events, currentSurface } = successfulFixture()
  const originalSnapshot = JSON.stringify(events)
  const originals = collectRecallableOriginals(events, currentSurface)
  assert.deepEqual(originals.map(item => item.seq), [1, 2, 3, 4])
  assert.deepEqual(originals.map(item => item.category), ['user', 'assistant', 'context', 'tool'])
  assert.deepEqual(originals.map(item => item.sourceKind), ['user', '', 'runtime-context', 'tool-result'])
  for (const secret of [SECRET_REASONING, SECRET_RAW_OUTPUT, FAILED_RAW_OUTPUT, CHECKPOINT_TEXT,
    'SYSTEM_PROMPT_MUST_NOT_BE_RECALLED', 'CURRENT_VISIBLE_AFTER_CHECKPOINT']) {
    assert.equal(JSON.stringify(originals).includes(secret), false, `must not expose ${secret}`)
  }
  assert.equal(originals[1].text, 'Retry budget is 4. RETRY must be idempotent.')
  assert.equal(originals[1].hiddenReasoningChars, SECRET_REASONING.length)
  assert.equal(originals[1].chars, originals[1].text.length)
  assert.equal(JSON.stringify(events), originalSnapshot, 'the read-only collector must not mutate events')
})

test('recall excludes a seq still on the current surface and reports full visible text without reasoning', () => {
  const { events } = successfulFixture()
  const originals = collectRecallableOriginals(events, [0, 2, 7])
  assert.deepEqual(originals.map(item => item.seq), [1, 3, 4])
  const visible = fullInspectorVisibleText(events[2])
  assert.equal(visible.text, 'Retry budget is 4. RETRY must be idempotent.')
  assert.equal(visible.chars, visible.text.length)
  assert.equal(visible.hiddenReasoningChars, SECRET_REASONING.length)
  assert.equal(JSON.stringify(visible).includes(SECRET_REASONING), false)
})

test('a summary not immediately closed by a checkpoint replace never unlocks recall', () => {
  const events = successfulFixture().events.filter(item => item.seq !== 7)
  // Make the next event after the summary an ordinary end rather than replace.
  events.splice(7, 0, event(12, 'compaction/end', { compactionId: 'compact-1', status: 'error' }))
  assert.deepEqual(collectRecallableOriginals(events, [0, 7, 11]), [])
  // Also reject a summary followed by a replacement that is not a checkpoint.
  const wrong = successfulFixture().events.map(item => item.seq === 7
    ? { ...item, data: { ...item.data, source: { kind: 'user' } } }
    : item)
  assert.deepEqual(collectRecallableOriginals(wrong, []), [])
})

test('recall search is literal, case-insensitive and exposes only bounded match excerpts', () => {
  const { events, currentSurface } = successfulFixture()
  const originals = collectRecallableOriginals(events, currentSurface)
  const retry = searchRecall(originals, '  rEtRy  ')
  assert.equal(retry.kind, 'search')
  assert.equal(retry.query, 'rEtRy')
  assert.equal(retry.totalMatches, 1)
  assert.equal(retry.entries.length, 1)
  assert.equal(retry.entries[0].seq, 2)
  assert.equal(retry.entries[0].matchCount, 2)
  assert.ok(retry.entries[0].excerpt.includes('Retry budget'))
  assert.equal(retry.hasMore, false)
  const path = searchRecall(originals, 'RECON_WRITER_FREEZE')
  assert.deepEqual(path.entries.map(entry => entry.seq), [1, 3])
  assert.equal(path.entries.find(entry => entry.seq === 3).matchCount, 2)
  assert.equal(path.totalMatches, 2)
  for (const secret of [SECRET_REASONING, SECRET_RAW_OUTPUT, FAILED_RAW_OUTPUT, CHECKPOINT_TEXT]) {
    assert.equal(searchRecall(originals, secret).totalMatches, 0)
  }
  assert.equal(searchRecall(originals, 'definitely absent').entries.length, 0)
  assert.equal(renderRecallValue(searchRecall(originals, 'definitely absent')).includes('没有找到'), true)
})

test('recall index is bounded, includes useful metadata and directs further discovery', () => {
  const originals = Array.from({ length: RECALL_INDEX_LIMIT + 5 }, (_, index) => ({
    seq: index + 1, category: 'user', sourceKind: 'user', chars: 800,
    hiddenReasoningChars: index === 3 ? 17 : 0, text: `node-${index + 1} ` + 'x'.repeat(800),
  }))
  const index = buildRecallIndex(originals)
  assert.equal(index.kind, 'index')
  assert.equal(index.total, RECALL_INDEX_LIMIT + 5)
  assert.equal(index.entries.length, RECALL_INDEX_LIMIT)
  assert.equal(index.hasMore, true)
  assert.ok(index.entries.every(entry => entry.excerpt.length <= 242))
  assert.equal(index.entries[0].hiddenReasoningChars, 0)
  assert.equal(index.entries[3].hiddenReasoningChars, 17)
  const rendered = renderRecallValue(index)
  assert.ok(rendered.includes(`共 ${RECALL_INDEX_LIMIT + 5} 个`))
  assert.ok(rendered.includes('用 query 搜索其余原文'))
  assert.ok(rendered.includes('已省略隐藏 reasoning 17 字符'))
  assert.ok(rendered.length < 20000)
  const empty = renderRecallValue(buildRecallIndex([]))
  assert.ok(empty.includes('当前会话没有可召回的原文'))
})

test('recall search reports total matches but bounds the returned entries', () => {
  const originals = Array.from({ length: 8 }, (_, index) => ({
    seq: index + 10, category: 'assistant', sourceKind: '', chars: 60,
    hiddenReasoningChars: 0, text: `needle appears in original ${index}`,
  }))
  const result = searchRecall(originals, 'needle')
  assert.equal(result.totalMatches, 8)
  assert.equal(result.entries.length, RECALL_SEARCH_LIMIT)
  assert.equal(result.hasMore, true)
  const rendered = renderRecallValue(result)
  assert.ok(rendered.includes('还有 3 个匹配未显示'))
  assert.equal(result.entries.some(entry => entry.seq === 17), false)
})

test('recall read paginates complete visible text in bounded UTF-16 pages', () => {
  const text = 'a'.repeat(3000) + '中'.repeat(6000) + '🙂'.repeat(500)
  assert.equal(text.length, 10000)
  const original = {
    seq: 88, category: 'user', sourceKind: 'user', chars: text.length,
    hiddenReasoningChars: 0, text,
  }
  const first = readRecall([original], 88, 0)
  assert.equal(first.kind, 'read')
  assert.equal(first.returnedChars, RECALL_READ_CHARS)
  assert.equal(first.hasMore, true)
  assert.equal(first.nextOffset, RECALL_READ_CHARS)
  assert.equal(first.text, text.slice(0, RECALL_READ_CHARS))
  let offset = first.nextOffset
  let reconstructed = first.text
  let pages = 1
  for (;;) {
    const page = readRecall([original], 88, offset)
    assert.equal(page.kind, 'read')
    reconstructed += page.text
    pages += 1
    if (!page.hasMore) {
      assert.equal(page.nextOffset, 0)
      assert.equal(page.returnedChars, 2000)
      break
    }
    assert.ok(page.nextOffset > offset)
    offset = page.nextOffset
  }
  assert.equal(pages, 3)
  assert.equal(reconstructed, text)
  assert.equal(Buffer.from(reconstructed, 'utf8').subarray(0, 10).length, 10)
  const rendered = renderRecallValue(first)
  assert.ok(rendered.includes('单次上限 4000'))
  assert.ok(rendered.includes('offset=4000'))
  assert.ok(rendered.includes('原文开始'))
  const pastEnd = readRecall([original], 88, 12000)
  assert.equal(pastEnd.kind, 'read')
  assert.equal(pastEnd.returnedChars, 0)
  assert.equal(pastEnd.hasMore, false)
  assert.equal(renderRecallValue(pastEnd).includes('本次返回 0 字符'), true)
  assert.deepEqual(readRecall([original], 77, 0), { kind: 'not_found', seq: 77, total: 1 })
  assert.ok(renderRecallValue(readRecall([original], 77, 0)).includes('不要猜测 seq'))
})

function execution(events, currentSurface, signal = new AbortController().signal) {
  let reads = 0
  const exec = {
    signal,
    agent: {
      session: {
        surface: { nodes: currentSurface },
        async readEvents() { reads += 1; return events },
      },
    },
  }
  return { exec, reads: () => reads }
}

test('the model-facing recall definition is typed, bounded and read-only concurrency safe', () => {
  const tool = createRecallTool()
  assert.equal(tool.name, RECALL_TOOL_NAME)
  assert.equal(RECALL_TOOL_NAME, 'reshape_recall')
  assert.ok(tool.description.includes('exact visible text'))
  assert.ok(tool.description.includes('Read-only'))
  assert.ok(tool.description.includes('never hidden reasoning'))
  assert.equal(tool.parameters.properties.query.type, 'string')
  assert.equal(tool.parameters.properties.seq.type, 'integer')
  assert.equal(tool.parameters.properties.offset.type, 'integer')
  assert.deepEqual(tool.parameters.required, undefined)
  assert.equal(tool.output.schema.oneOf.length, 4)
  assert.deepEqual(tool.output.schema.oneOf.map(branch => branch.properties.kind.const),
    ['index', 'search', 'read', 'not_found'])
  assert.equal(tool.isConcurrencySafe({}), true)
  const rendered = tool.output.render({}, { kind: 'not_found', seq: 3, total: 2 })
  assert.equal(rendered.length, 1)
  assert.equal(rendered[0].type, 'text')
  assert.ok(rendered[0].text.includes('seq 3 不在可召回原文中'))
})

test('recall tool defaults to index and supports search, paginated read and not-found read-only', async () => {
  const { events, currentSurface } = successfulFixture()
  const snapshot = JSON.stringify(events)
  const session = execution(events, currentSurface)
  const tool = createRecallTool()
  const index = await tool.execute({}, session.exec)
  assert.equal(index.kind, 'index')
  assert.equal(index.total, 4)
  assert.deepEqual(index.entries.map(entry => entry.seq), [1, 2, 3, 4])
  assert.equal(JSON.stringify(index).includes(SECRET_REASONING), false)
  const blankQuery = await tool.execute({ query: '   ' }, session.exec)
  assert.deepEqual(blankQuery, index)
  const found = await tool.execute({ query: 'recon_writer_freeze' }, session.exec)
  assert.equal(found.kind, 'search')
  assert.equal(found.totalMatches, 2)
  const read = await tool.execute({ seq: 2, offset: 0 }, session.exec)
  assert.equal(read.kind, 'read')
  assert.equal(read.text, 'Retry budget is 4. RETRY must be idempotent.')
  assert.equal(read.hasMore, false)
  assert.equal(read.nextOffset, 0)
  assert.equal(JSON.stringify(read).includes(SECRET_REASONING), false)
  const notFound = await tool.execute({ seq: 8 }, session.exec)
  assert.deepEqual(notFound, { kind: 'not_found', seq: 8, total: 4 })
  assert.equal(session.reads(), 5)
  assert.equal(JSON.stringify(events), snapshot, 'the tool must only read the session')
  for (const value of [index, found, read, notFound]) {
    const rendered = tool.output.render({}, value)
    assert.equal(rendered[0].type, 'text')
    assert.ok(rendered[0].text.length > 0)
    for (const secret of [SECRET_REASONING, SECRET_RAW_OUTPUT, FAILED_RAW_OUTPUT, CHECKPOINT_TEXT]) {
      assert.equal(rendered[0].text.includes(secret), false)
    }
  }
})

test('recall tool rejects ambiguous or invalid arguments before reading the session', async () => {
  const { events, currentSurface } = successfulFixture()
  const session = execution(events, currentSurface)
  const tool = createRecallTool()
  await assert.rejects(tool.execute({ seq: 1, query: 'x' }, session.exec), /不能同时提供/)
  await assert.rejects(tool.execute({ offset: 1 }, session.exec), /只能与 seq/)
  await assert.rejects(tool.execute({ seq: 1, offset: -1 }, session.exec), /非负整数/)
  await assert.rejects(tool.execute({ query: 'x'.repeat(RECALL_QUERY_MAX_CHARS + 1) }, session.exec), /最长 200/)
  await assert.rejects(tool.execute({}, { signal: new AbortController().signal }), /只能由带会话/)
  const controller = new AbortController()
  controller.abort(new Error('caller stopped'))
  const aborted = execution(events, currentSurface, controller.signal)
  await assert.rejects(tool.execute({}, aborted.exec), /caller stopped/)
  assert.equal(aborted.reads(), 0)
  assert.equal(session.reads(), 0)
})

test('only the primary engine registers reshape_recall once; follower engines share it without redefining', () => {
  const ctx = new Context()
  const registrations = []
  const disposals = []
  ctx.provide('tokenMeter', {
    measure() { return { nodes: [] } },
    estimateMessage() { return 10 },
  })
  ctx.provide('sessionProjections', {
    register() { return { stateOf() { return undefined } } },
  })
  ctx.provide('tools', {
    register(tool) {
      registrations.push(tool)
      return () => { disposals.push(tool.name) }
    },
  })
  new ReshapeContextEngine(ctx, {})
  // Preset engines live in an isolated compaction scope but share the host's
  // control, commands, projection and tools registries.
  new ReshapeContextEngine(ctx.isolate(['compaction']), {})
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].name, RECALL_TOOL_NAME)
  assert.equal(typeof registrations[0].execute, 'function')
  assert.equal(registrations[0].isConcurrencySafe({}), true)
  assert.deepEqual(disposals, [])
})
