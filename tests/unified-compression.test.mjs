import { cases } from './fixtures/reply-quality.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import { Session } from '@deepseek-ai/dsh-session-store'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { SessionId, checkSessionLog } from '@deepseek-ai/dsh-session'
import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import {
  createAssistantMessage,
  createSystemMessage,
  createToolResultMessage,
  createUserMessage,
} from '@deepseek-ai/dsh-llm'

import { ReshapeContextEngine } from '../lib/engine.js'
import { LARGE_TOOL_RESULT_MIN_CHARS } from '../lib/selection.js'

const FINAL = 'The final answer reports the concrete result, file path, command, and remaining limitation '
  + 'with enough detail to make an answer-unit summary worthwhile for the next reader.'

function makeSession(id) {
  const sessionId = SessionId(`unified-${id}`)
  const log = checkSessionLog(sessionId, undefined, undefined, undefined, 'snapshot')
  const data = new ArraySessionData(log, {
    getState() { return undefined },
    getStates() { return { entries: {} } },
  })
  const session = Session.fromData(data, { mode: 'create' })
  session.toolHistory = () => ({ tools: [], updates: [] })
  const sys = session.append('system/message', {
    turn: 0, step: 0, message: createSystemMessage('Unified compression test system prompt.'),
  }, { surfaceOp: 'append' })
  return { session, sys }
}

function appendReply(session, turn, text, step = 1) {
  return session.append('assistant/message', {
    turn,
    step,
    message: createAssistantMessage({
      content: [{ type: 'text', text }],
      source: { provider: 'engine-provider', model: 'engine-model' },
    }),
    stream: [],
  }, { surfaceOp: 'append' })
}

function addTurn(session, turn, text = FINAL) {
  session.append('turn/start', { turn })
  const user = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: `user turn ${turn}` }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn, step: 1 })
  const assistant = appendReply(session, turn, text)
  session.append('step/end', { turn, step: 1 })
  return { user: user.seq, assistant: assistant.seq }
}

function addToolTurn(session, turn, toolText, finalText = FINAL) {
  session.append('turn/start', { turn })
  const user = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: `user turn ${turn}` }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  const tools = Array.isArray(toolText) ? toolText : [{ text: toolText, isError: false }]
  const pairs = tools.map((tool, index) => {
    const step = index + 1
    session.append('step/start', { turn, step })
    const callId = `call-${turn}-${step}`
    const call = session.append('assistant/message', {
      turn,
      step,
      message: createAssistantMessage({
        content: [
          { type: 'text', text: 'I will inspect the workspace with the read tool.' },
          { type: 'tool-call', id: callId, name: 'read', arguments: '{"path":"large.log"}' },
        ],
        source: { provider: 'engine-provider', model: 'engine-model' },
      }),
      stream: [],
    }, { surfaceOp: 'append' })
    session.append('tool/call', {
      turn, step, callId, name: 'read', arguments: '{"path":"large.log"}',
    })
    const result = session.append('tool/result', {
      turn,
      step,
      message: createToolResultMessage({
        callId,
        content: [{ type: 'text', text: tool.text }],
        isError: tool.isError,
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step })
    return { call: call.seq, result: result.seq }
  })
  const step = tools.length + 1
  session.append('step/start', { turn, step })
  const final = appendReply(session, turn, finalText, step)
  session.append('step/end', { turn, step })
  return { user: user.seq, ...pairs[0], final: final.seq }
}

function chunksFor(text) {
  return [
    { type: 'text-delta', index: 0, text },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function makeHarness(summary = 'Unified answer summary.', malformedFirst = false) {
  const ctx = new Context()
  const logs = []
  const calls = []
  const originalInfo = ctx.logger.info
  ctx.logger.info = message => {
    logs.push(String(message))
    return originalInfo.call(ctx.logger, message)
  }
  ctx.provide('tokenMeter', {
    measure(session) {
      return {
        nodes: session.surface.nodes.map(seq => ({ seq, tokens: 100, heuristicTokens: 100 })),
      }
    },
    estimateMessage() { return 10 },
  })
  ctx.provide('llm', {
    async *stream(options) {
      calls.push(options)
      const output = malformedFirst && calls.length === 1 ? '{' : JSON.stringify({ version: 1, summary })
      for (const chunk of chunksFor(output)) {
        yield chunk
      }
    },
  })
  ctx.provide('sessions', { async flush() {} })
  ctx.provide('sessionProjections', {
    register() { return { stateOf() { return undefined } } },
  })
  const engine = new ReshapeContextEngine(ctx, {
    summarizationProvider: 'engine-provider',
    summarizationModel: 'engine-model',
    timeoutMs: 5000,
  })
  return { ctx, engine, logs, calls }
}

function agentFor(session) {
  return { session, options: { provider: 'engine-provider', model: 'engine-model' } }
}

function attemptRecords(logs) {
  return logs
    .filter(line => line.startsWith('reshape-context {'))
    .map(line => JSON.parse(line.slice('reshape-context '.length)))
}

function signal() {
  return new AbortController().signal
}

test('one answer-unit transaction replaces the final reply and its tool evidence, never the user message', async () => {
  const { session, sys } = makeSession('tool-unit')
  const turn = addToolTurn(session, 1, 'LARGE_TOOL_OUTPUT '.repeat(200))
  const { engine, logs, calls } = makeHarness()
  await engine.onTurnStopping(agentFor(session), 1, signal())

  assert.equal(calls.length, 1)
  const costs = logs.filter(line => line.startsWith('reshape-cost ')).map(line => JSON.parse(line.slice('reshape-cost '.length)))
  assert.deepEqual(costs.map(c => c.stage), ['summary', 'committed'])
  assert.equal(costs[1].before - costs[1].after, 290)
  const request = [...calls[0].messages].map(message => JSON.stringify(message)).join('\n')
  assert.match(request, /LARGE_TOOL_OUTPUT/)
  assert.match(request, /final answer reports the concrete result/i)
  assert.equal(session.surface.nodes.length, 3)
  assert.deepEqual(session.surface.nodes.slice(0, 2), [sys.seq, turn.user])
  const cp = session.eventAt(session.surface.nodes[2])
  assert.equal(cp.type, 'user/message')
  assert.equal(cp.surfaceOp.op, 'replace')
  assert.equal(cp.surfaceOp.startSeq, turn.call)
  assert.equal(cp.surfaceOp.endSeq, turn.final)
  assert.equal(isCompactCheckpointSource(cp.data.source), true)
  const records = attemptRecords(logs)
  assert.equal(records.filter(record => record.outcome === 'compacted').length, 1)
  assert.equal(records.some(record => record.trigger !== 'turn-stopping'), false)
})

test('a large tool result lifts the short-reply floor; a short tool turn without one still skips', async () => {
  const large = makeSession('short-large-tool')
  addToolTurn(large.session, 1, 'x'.repeat(LARGE_TOOL_RESULT_MIN_CHARS), 'OK')
  const h = makeHarness()
  await h.engine.onTurnStopping(agentFor(large.session), 1, signal())
  assert.equal(h.calls.length, 1)
  assert.ok(attemptRecords(h.logs).some(record => record.outcome === 'compacted'))

  const small = makeSession('short-small-tool')
  addToolTurn(small.session, 1, 'small output', 'OK')
  const h2 = makeHarness()
  await h2.engine.onTurnStopping(agentFor(small.session), 1, signal())
  assert.equal(h2.calls.length, 0)
  assert.ok(attemptRecords(h2.logs).some(record => record.reason === 'reply_too_short'))

  const plain = makeSession('short-plain')
  addTurn(plain.session, 1, 'OK')
  const h3 = makeHarness()
  await h3.engine.onTurnStopping(agentFor(plain.session), 1, signal())
  assert.equal(h3.calls.length, 0)
})

test('the old pre-step, request-error, and compactIfNeeded triggers cannot run another compression path', async () => {
  const { session } = makeSession('old-triggers-off')
  addTurn(session, 1)
  const { ctx, engine, calls } = makeHarness()
  const agent = agentFor(session)
  const fallbackDecision = { kind: 'enter', messages: [] }

  const decision = await ctx.waterfall('agent/pre-step', {
    agent,
    turn: 1,
    step: 1,
    signal: signal(),
    modelSelection: { provider: 'engine-provider', model: 'engine-model' },
    messages: [],
  }, async () => fallbackDecision)
  assert.equal(decision, fallbackDecision)
  assert.equal(calls.length, 0)

  const fallbackError = { kind: 'continue' }
  const action = await ctx.waterfall('agent/request-error', {
    agent,
    turn: 1,
    signal: signal(),
    failure: { code: 'CONTEXT_WINDOW_EXCEEDED' },
  }, async () => fallbackError)
  assert.equal(action, fallbackError)
  assert.equal(calls.length, 0)

  for (const trigger of ['pressure', 'model-switch', 'context-overflow']) {
    assert.equal(await engine.compactIfNeeded(agent, trigger, signal()), null)
  }
  assert.equal(calls.length, 0)
  assert.equal(session.surface.nodes.length, 3)
})

test('manual compactNow uses the same answer unit, including large tool evidence', async () => {
  const { session } = makeSession('manual-tool-unit')
  const turn = addToolTurn(session, 1, 'manual tool evidence '.repeat(120))
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const { engine, calls } = makeHarness()
  const agent = {
    ...agentFor(session),
    async runMaintenance(task) { return await task(signal()) },
  }

  const result = await engine.compactNow(agent, signal())
  assert.ok(result)
  assert.equal(calls.length, 1)
  const request = [...calls[0].messages].map(message => JSON.stringify(message)).join('\n')
  assert.match(request, /manual tool evidence/)
  const cp = session.eventAt(session.surface.nodes.at(-1))
  assert.equal(cp.surfaceOp.startSeq, turn.call)
  assert.equal(cp.surfaceOp.endSeq, turn.final)
  assert.equal(await engine.compactNow(agent, signal()), null)
  assert.equal(calls.length, 1)
})

test('a tool result before a later user message is outside the next answer unit', async () => {
  const { session } = makeSession('user-boundary')
  addToolTurn(session, 1, 'x'.repeat(LARGE_TOOL_RESULT_MIN_CHARS))
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  session.append('turn/start', { turn: 2 })
  const lateUser = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'new user boundary' }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 2, step: 1 })
  const reply = appendReply(session, 2, FINAL)
  session.append('step/end', { turn: 2, step: 1 })
  const { engine, calls } = makeHarness()
  await engine.onTurnStopping(agentFor(session), 2, signal())
  assert.equal(calls.length, 1)
  const cp = session.eventAt(session.surface.nodes.at(-1))
  assert.equal(cp.surfaceOp.startSeq, reply.seq)
  assert.equal(cp.surfaceOp.endSeq, reply.seq)
  assert.ok(!cp.sourceEventSeqs.includes(lateUser.seq))
})

test('short answer gate counts trimmed UTF-16 units at both thresholds', async () => {
  for (const [replyLength, toolLength, calls] of [[159, 1999, 0], [160, 1999, 1], [159, 2000, 1]]) {
    const { session } = makeSession('floor-' + replyLength + '-' + toolLength)
    const padded = length => '  😀' + 'x'.repeat(length - 2) + '\n '
    addToolTurn(session, 1, padded(toolLength), padded(replyLength))
    const before = [...session.surface.nodes]
    const h = makeHarness()
    await h.engine.onTurnStopping(agentFor(session), 1, signal())
    assert.equal(h.calls.length, calls)
    if (!calls) assert.deepEqual(session.surface.nodes, before)
  }
})

test('individually trimmed tool results accumulate within one answer, including errors', async () => {
  for (const [length, summary, expected] of [
    [999, 'Evidence retained', 'reply_too_short'],
    [1000, 'Evidence retained', 'compacted'],
    [1000, '好了', 'checkpoint_invalid'],
  ]) {
    const { session } = makeSession('aggregate-' + expected)
    const turn = addToolTurn(session, 1, [
      { text: '  ' + '😀'.repeat(500) + '  ', isError: false },
      { text: '\n' + 'x'.repeat(length) + '  ', isError: true },
    ], '好了')
    const before = [...session.surface.nodes]
    const h = makeHarness(summary)
    await h.engine.onTurnStopping(agentFor(session), 1, signal())
    assert.equal(h.calls.length, length === 999 ? 0 : 1)
    assert.ok(attemptRecords(h.logs).some(r => expected === 'compacted' ? r.outcome === expected : r.reason === expected))
    if (expected === 'compacted') {
      assert.equal(session.eventAt(session.surface.nodes.at(-1)).surfaceOp.startSeq, turn.call)
    } else {
      assert.deepEqual(session.surface.nodes, before)
    }
  }
})

test('repair cannot commit a trimmed short echo over large tool evidence', async () => {
  const { session } = makeSession('repair-echo')
  addToolTurn(session, 1, 'x'.repeat(LARGE_TOOL_RESULT_MIN_CHARS), 'OK')
  const before = [...session.surface.nodes]
  const h = makeHarness('  OK  ', true)
  await h.engine.onTurnStopping(agentFor(session), 1, signal())
  assert.equal(h.calls.length, 2)
  assert.deepEqual(session.surface.nodes, before)
  assert.ok(attemptRecords(h.logs).some(r => r.reason === 'checkpoint_invalid'))
})

// Replay controlled model outputs. Bad submissions are measured, never required.
test('reply quality replay: separate engine acceptance from fixture fidelity', async t => {
  const ids = new Set(cases.map(c => c.id))
  assert.equal(ids.size, cases.length)
  assert.ok(ids.has('aggregate') && ids.size >= 8)
  for (const c of cases) {
    const faithful = text => c.required.every(key => text.includes(key))
      && !c.forbidden.some(key => text.includes(key))
    assert.ok(c.required.length && faithful(c.good) && !faithful(c.bad), c.id)
    assert.ok(c.final.trim().length < 160)
    const large = c.tools.some(tool => tool.text.trim().length >= LARGE_TOOL_RESULT_MIN_CHARS)
    assert.equal(large, c.id !== 'aggregate', c.id)
    assert.ok(c.tools.reduce((n, tool) => n + tool.text.trim().length, 0) >= LARGE_TOOL_RESULT_MIN_CHARS)
    for (const kind of ['good', 'bad']) {
      const { session } = makeSession(c.id + '-' + kind)
      const turn = addToolTurn(session, 1, c.tools, c.final)
      const before = [...session.surface.nodes]
      const h = makeHarness(c[kind])
      await h.engine.onTurnStopping(agentFor(session), 1, signal())
      const records = attemptRecords(h.logs)
      const committed = records.some(r => r.outcome === 'compacted')
      t.diagnostic([c.id, kind, committed ? 'committed' : records.at(-1)?.reason].join(' '))
      assert.equal(h.calls.length, 1, c.id)
      if (kind === 'good') assert.ok(committed, c.id)
      if (c[kind].trim() === c.final.trim()) {
        assert.equal(committed, false)
        assert.ok(records.some(r => r.reason === 'checkpoint_invalid'))
      }
      if (!committed) {
        assert.equal(h.logs.filter(line => line.startsWith('reshape-cost ')).length, 1)
        assert.deepEqual(session.surface.nodes, before)
        continue
      }
      const cp = session.eventAt(session.surface.nodes.at(-1))
      assert.equal(cp.surfaceOp.startSeq, turn.call)
      assert.equal(cp.surfaceOp.endSeq, turn.final)
      const rendered = session.deriveEventMessage(cp).content.map(b => b.text).join('')
      assert.ok(rendered.includes(c[kind]), c.id)
      assert.equal(faithful(rendered), kind === 'good', c.id)
    }
  }
})

test('format repair does not classify a write claim by wording', async () => {
  const { session } = makeSession('write-repair')
  const path = 'internal-fixture.json'
  addToolTurn(session, 1, [{ text: 'EACCES 写入 ' + path + ' 失败', isError: true }])
  const h = makeHarness(path + ' 已写入。', true)
  await h.engine.onTurnStopping(agentFor(session), 1, signal())
  assert.equal(h.calls.length, 2)
  assert.ok(!h.logs.join(' ').includes(path))
  assert.ok(attemptRecords(h.logs).some(r => r.outcome === 'compacted'))
})
