import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import {
  REPLY_SUMMARY_TABLE_LIMIT,
  forgetReplySummary,
  lookupReplySummary,
  rememberReplySummary,
  rewriteSubagentSettledMessage,
} from '../lib/subagent-reply.js'

const HEADER = 'Background subagent worker finished and will do no further work unless you send it more.'
const LABEL = 'Its closing message:'

function textMessage(content, {
  id = 'settled-message',
  senderSessionId = 'child-session',
  stopReason = 'completed',
  source,
  ...extra
} = {}) {
  return {
    id,
    role: 'user',
    content,
    source: source ?? {
      kind: 'subagent-settled',
      form: 'notice',
      summary: HEADER,
      stopReason,
      senderSessionId,
    },
    ...extra,
  }
}

function noticeContent(closing, { label = LABEL, structured, diagnostic } = {}) {
  return [
    { type: 'text', text: HEADER },
    ...(label === undefined ? [] : [{ type: 'text', text: label }]),
    ...closing.map(text => ({ type: 'text', text })),
    ...(structured === undefined ? [] : [{ type: 'text', text: `Structured result: ${JSON.stringify(structured)}` }]),
    ...(diagnostic === undefined ? [] : [{ type: 'text', text: diagnostic }]),
  ]
}

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) freezeDeep(child)
  }
  return value
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

test('replaces closing text with the remembered summary and preserves header, label, tail, source, id and extra fields', () => {
  const childId = 'child-success'
  const original = 'Full original answer with details.'
  const summary = 'Short summary: details preserved.'
  rememberReplySummary(childId, original, summary)

  const content = noticeContent([original], {
    structured: { ok: true, count: 3 },
    diagnostic: 'The user stopped this subagent.',
  })
  const message = textMessage(content, {
    id: 'settled-success',
    senderSessionId: childId,
    stopReason: 'aborted',
    metadata: { seq: 42 },
  })
  freezeDeep(message)
  const before = structuredClone(message)

  const replaced = rewriteSubagentSettledMessage(message)

  assert.ok(replaced)
  assert.notEqual(replaced, message)
  assert.deepEqual(message, before, 'input message must not be mutated')
  assert.equal(replaced.role, 'user')
  assert.equal(replaced.id, 'settled-success')
  assert.equal(replaced.source, message.source)
  assert.equal(replaced.source.kind, 'subagent-settled')
  assert.equal(replaced.source.senderSessionId, childId)
  assert.equal(replaced.source.stopReason, 'aborted')
  assert.deepEqual(replaced.metadata, { seq: 42 })
  assert.equal(replaced.content.length, content.length)
  assert.deepEqual(replaced.content[0], { type: 'text', text: HEADER })
  assert.deepEqual(replaced.content[1], { type: 'text', text: LABEL })
  assert.deepEqual(replaced.content[2], { type: 'text', text: summary })
  assert.deepEqual(replaced.content.slice(3), [
    { type: 'text', text: 'Structured result: {"ok":true,"count":3}' },
    { type: 'text', text: 'The user stopped this subagent.' },
  ])
  assert.equal(replaced.content[0], content[0])
  assert.equal(replaced.content[1], content[1])
  assert.equal(replaced.content[3], content[3])
  assert.equal(replaced.content[4], content[4])
})

test('fingerprints contiguous closing blocks concatenated with no separator and collapses them into one block', () => {
  const childId = 'child-multiblock'
  const blocks = ['First sentence. ', 'Second sentence.']
  rememberReplySummary(childId, blocks.join(''), 'Combined summary.')
  const content = noticeContent(blocks, { structured: { answer: 42 } })
  const message = textMessage(content, { senderSessionId: childId })

  const replaced = rewriteSubagentSettledMessage(message)

  assert.ok(replaced)
  assert.deepEqual(replaced.content, [
    { type: 'text', text: HEADER },
    { type: 'text', text: LABEL },
    { type: 'text', text: 'Combined summary.' },
    { type: 'text', text: 'Structured result: {"answer":42}' },
  ])
})

test('does not match an alternate newline joining of the same closing blocks', () => {
  const childId = 'child-newline'
  rememberReplySummary(childId, 'PART ONE\nPART TWO', 'Summary.')
  const message = textMessage(noticeContent(['PART ONE', 'PART TWO']), { senderSessionId: childId })
  assert.equal(rewriteSubagentSettledMessage(message), null)
})

test('returns null when no summary is remembered for the sender session', () => {
  const message = textMessage(noticeContent(['Original reply.']), { senderSessionId: 'child-unknown' })
  const before = structuredClone(message)
  assert.equal(rewriteSubagentSettledMessage(message), null)
  assert.deepEqual(message, before)
})

test('returns null when the original closing text does not match the remembered fingerprint', () => {
  const childId = 'child-mismatch'
  rememberReplySummary(childId, 'The answer that was summarized.', 'Summary.')
  const message = textMessage(noticeContent(['A different answer.']), {
    id: 'mismatch',
    senderSessionId: childId,
  })
  assert.equal(rewriteSubagentSettledMessage(message), null)

  rememberReplySummary(childId, 'A different answer.', 'New summary.')
  const replaced = rewriteSubagentSettledMessage(message)
  assert.ok(replaced)
  assert.deepEqual(replaced.content[2], { type: 'text', text: 'New summary.' })
})

test('isolates summaries by senderSessionId', () => {
  const original = 'Same answer text.'
  rememberReplySummary('child-a', original, 'Summary A.')
  const fromB = textMessage(noticeContent([original]), { senderSessionId: 'child-b' })
  assert.equal(rewriteSubagentSettledMessage(fromB), null)

  const fromA = textMessage(noticeContent([original]), { senderSessionId: 'child-a' })
  const replaced = rewriteSubagentSettledMessage(fromA)
  assert.ok(replaced)
  assert.deepEqual(replaced.content[2], { type: 'text', text: 'Summary A.' })
})

test('is idempotent: a closing already equal to the current summary is never replaced again', () => {
  const childId = 'child-idempotent'
  const original = 'Original long answer.'
  const summary = 'Current summary.'
  rememberReplySummary(childId, original, summary)
  const first = textMessage(noticeContent([original]), { senderSessionId: childId })
  const replaced = rewriteSubagentSettledMessage(first)
  assert.ok(replaced)
  assert.deepEqual(replaced.content[2], { type: 'text', text: summary })
  assert.equal(rewriteSubagentSettledMessage(replaced), null, 'already replaced message is a no-op')
  assert.equal(replaced.content.length, first.content.length)
  assert.deepEqual(replaced.content[0], first.content[0])
  assert.deepEqual(replaced.content[1], first.content[1])

  const manuallyCompressed = textMessage(noticeContent([summary]), { senderSessionId: childId })
  assert.equal(rewriteSubagentSettledMessage(manuallyCompressed), null, 'closing equal to the current summary is a no-op')
})

test('does not reuse an older summary after the same session remembers a newer reply', () => {
  const childId = 'child-reused'
  rememberReplySummary(childId, 'First original.', 'First summary.')
  const firstNotice = textMessage(noticeContent(['First original.']), {
    id: 'first-notice',
    senderSessionId: childId,
  })
  const firstReplaced = rewriteSubagentSettledMessage(firstNotice)
  assert.ok(firstReplaced)
  assert.deepEqual(firstReplaced.content[2], { type: 'text', text: 'First summary.' })

  rememberReplySummary(childId, 'Second original.', 'Second summary.')
  const secondNotice = textMessage(noticeContent(['Second original.']), {
    id: 'second-notice',
    senderSessionId: childId,
  })
  const secondReplaced = rewriteSubagentSettledMessage(secondNotice)
  assert.ok(secondReplaced)
  assert.deepEqual(secondReplaced.content[2], { type: 'text', text: 'Second summary.' })
  assert.equal(rewriteSubagentSettledMessage(firstNotice), null)
  assert.equal(rewriteSubagentSettledMessage(firstReplaced), null, 'old summary content must not be re-wrapped')
})

test('returns null for omitted or empty closing notices', () => {
  const childId = 'child-omitted'
  rememberReplySummary(childId, 'Anything.', 'Summary.')

  const omitted = [
    { type: 'text', text: HEADER },
    { type: 'text', text: 'It sent you a message just before finishing, so its closing message is omitted.' },
  ]
  assert.equal(rewriteSubagentSettledMessage(textMessage(omitted, { senderSessionId: childId })), null)

  const leftNone = [
    { type: 'text', text: HEADER },
    { type: 'text', text: 'It left no closing message.' },
  ]
  assert.equal(rewriteSubagentSettledMessage(textMessage(leftNone, { senderSessionId: childId })), null)

  const inlineLabel = [
    { type: 'text', text: HEADER },
    { type: 'text', text: 'Its closing message: Anything.' },
  ]
  assert.equal(rewriteSubagentSettledMessage(textMessage(inlineLabel, { senderSessionId: childId })), null)
})

test('returns null when the closing label is followed by no closing text', () => {
  const childId = 'child-label-only'
  rememberReplySummary(childId, 'Anything.', 'Summary.')
  assert.equal(rewriteSubagentSettledMessage(textMessage(noticeContent([]), {
    senderSessionId: childId,
  })), null)
  assert.equal(rewriteSubagentSettledMessage(textMessage(noticeContent([], { structured: { ok: true } }), {
    senderSessionId: childId,
  })), null)
})

test('recognizes the closing label after trimming surrounding whitespace and keeps the original label block', () => {
  const childId = 'child-label-space'
  rememberReplySummary(childId, 'Whitespace answer.', 'Whitespace summary.')
  const labelBlock = { type: 'text', text: '  Its closing message: \n' }
  const content = [
    { type: 'text', text: HEADER },
    labelBlock,
    { type: 'text', text: 'Whitespace answer.' },
  ]
  const replaced = rewriteSubagentSettledMessage(textMessage(content, { senderSessionId: childId }))
  assert.ok(replaced)
  assert.equal(replaced.content[1], labelBlock)
  assert.deepEqual(replaced.content[2], { type: 'text', text: 'Whitespace summary.' })
  assert.deepEqual(replaced.content[0], content[0])
})

test('preserves known local user-stop and failure diagnostics when no structured result is present', () => {
  for (const [childId, diagnostic, stopReason] of [
    ['child-user-stop', 'The user stopped this subagent.', 'aborted'],
    ['child-failure', 'Subagent failure (code: RATE_LIMIT; HTTP status: 429)', 'error'],
  ]) {
    const original = 'Partial answer.'
    const summary = `Summary for ${childId}.`
    rememberReplySummary(childId, original, summary)
    const content = noticeContent([original], { diagnostic })
    const message = textMessage(content, { senderSessionId: childId, stopReason })
    const replaced = rewriteSubagentSettledMessage(message)
    assert.ok(replaced, childId)
    assert.equal(replaced.content.length, content.length)
    assert.equal(replaced.content.at(-1), content.at(-1), `${childId}: diagnostic block must be preserved verbatim`)
    assert.deepEqual(replaced.content[2], { type: 'text', text: summary })
  }
})

test('keeps everything from the structured result onward, including an otherwise unrecognized diagnostic', () => {
  const childId = 'child-structured-tail'
  rememberReplySummary(childId, 'Answer before structured output.', 'Summary before structured output.')
  const structuredBlock = { type: 'text', text: 'Structured result: {"verdict":"pass","items":[1,2,3]}' }
  const diagnosticBlock = { type: 'text', text: 'Provider detail that is intentionally not guessed as a known diagnostic.' }
  const content = [
    { type: 'text', text: HEADER },
    { type: 'text', text: LABEL },
    { type: 'text', text: 'Answer before structured output.' },
    structuredBlock,
    diagnosticBlock,
  ]
  const message = textMessage(content, { senderSessionId: childId, stopReason: 'error' })
  const replaced = rewriteSubagentSettledMessage(message)
  assert.ok(replaced)
  assert.deepEqual(replaced.content.slice(0, 3), [
    { type: 'text', text: HEADER },
    { type: 'text', text: LABEL },
    { type: 'text', text: 'Summary before structured output.' },
  ])
  assert.equal(replaced.content[3], structuredBlock)
  assert.equal(replaced.content[4], diagnosticBlock)
})

test('treats an answer block that merely starts with "Structured result:" mid-answer as closing text', () => {
  const childId = 'child-structured-in-answer'
  const blocks = [
    'Here is my explanation.',
    'Structured result: this is a quotation, not the runtime tail.',
    'Final sentence.',
  ]
  rememberReplySummary(childId, blocks.join(''), 'Whole answer summary.')
  const content = noticeContent(blocks, { diagnostic: 'The user stopped this subagent.' })
  const message = textMessage(content, { senderSessionId: childId })
  const replaced = rewriteSubagentSettledMessage(message)
  assert.ok(replaced)
  assert.equal(replaced.content.length, 4)
  assert.deepEqual(replaced.content[2], { type: 'text', text: 'Whole answer summary.' })
  assert.equal(replaced.content[3].text, 'The user stopped this subagent.')
})

test('passes through the original when the final answer block itself starts with "Structured result:"', () => {
  const childId = 'child-ambiguous-tail'
  const original = 'Structured result: this is my actual answer.'
  rememberReplySummary(childId, original, 'Summary.')
  const message = textMessage(noticeContent([original]), { senderSessionId: childId })
  assert.equal(rewriteSubagentSettledMessage(message), null)
})

test('passes through unchanged rather than guess at an unrecognized provider diagnostic', () => {
  const childId = 'child-unknown-diagnostic'
  const original = 'Substantive answer.'
  rememberReplySummary(childId, original, 'Summary.')
  const content = noticeContent([original], { diagnostic: 'Provider reported: upstream connection closed.' })
  const message = textMessage(content, { senderSessionId: childId, stopReason: 'error' })
  assert.equal(rewriteSubagentSettledMessage(message), null)

  const structuredContent = noticeContent([original], {
    structured: { ok: false },
    diagnostic: 'Provider reported: upstream connection closed.',
  })
  const replaced = rewriteSubagentSettledMessage(textMessage(structuredContent, {
    senderSessionId: childId,
    stopReason: 'error',
  }))
  assert.ok(replaced, 'with a structured tail the same unknown diagnostic is preserved')
  assert.equal(replaced.content.at(-1), structuredContent.at(-1))
})

test('only rewrites user-role subagent-settled notices with a nonempty senderSessionId', () => {
  const childId = 'child-shape'
  rememberReplySummary(childId, 'Shape answer.', 'Shape summary.')
  const content = noticeContent(['Shape answer.'])
  const valid = textMessage(content, { senderSessionId: childId })
  assert.ok(rewriteSubagentSettledMessage(valid))

  assert.equal(rewriteSubagentSettledMessage({ ...valid, role: 'assistant' }), null)
  assert.equal(rewriteSubagentSettledMessage({ ...valid, source: { ...valid.source, kind: 'user' } }), null)
  assert.equal(rewriteSubagentSettledMessage({
    ...valid,
    source: { kind: 'subagent-settled', form: 'notice', summary: HEADER, stopReason: 'completed' },
  }), null)
  assert.equal(rewriteSubagentSettledMessage({ ...valid, source: { ...valid.source, senderSessionId: '' } }), null)
  assert.equal(rewriteSubagentSettledMessage({ ...valid, source: { ...valid.source, senderSessionId: 42 } }), null)
  assert.equal(rewriteSubagentSettledMessage({ ...valid, source: undefined }), null)
  assert.equal(rewriteSubagentSettledMessage({ ...valid, source: null }), null)
  assert.equal(rewriteSubagentSettledMessage({ ...valid, content: 'not-an-array' }), null)
  assert.equal(rewriteSubagentSettledMessage({
    ...valid,
    content: [{ type: 'text', text: LABEL }, { type: 'text', text: 42 }],
  }), null)
  assert.equal(rewriteSubagentSettledMessage(null), null)
  assert.equal(rewriteSubagentSettledMessage({}), null)
})

test('ignores empty, whitespace-only or invalid registration inputs without changing existing records', () => {
  const childId = 'child-empty'
  rememberReplySummary(childId, 'Some answer.', '')
  assert.equal(lookupReplySummary(childId), undefined)
  rememberReplySummary(childId, 'Some answer.', '   \n\t')
  assert.equal(lookupReplySummary(childId), undefined)
  rememberReplySummary(childId, '', 'Some summary.')
  assert.equal(lookupReplySummary(childId), undefined)
  rememberReplySummary(childId, '  \n', 'Some summary.')
  assert.equal(lookupReplySummary(childId), undefined)
  rememberReplySummary('   ', 'Some answer.', 'Some summary.')
  assert.equal(lookupReplySummary('   '), undefined)
  const message = textMessage(noticeContent(['Some answer.']), { senderSessionId: childId })
  assert.equal(rewriteSubagentSettledMessage(message), null)

  rememberReplySummary(childId, 'Kept answer.', 'Kept summary.')
  rememberReplySummary(childId, 'Other answer.', '')
  assert.equal(lookupReplySummary(childId).summary, 'Kept summary.')
  rememberReplySummary(childId, '', 'Other summary.')
  assert.equal(lookupReplySummary(childId).summary, 'Kept summary.')
})

test('retains only digest, length and summary, overwrites by sessionId, and can forget a record', () => {
  const childId = 'child-record'
  const original = 'A longer original answer that must not be retained.'
  rememberReplySummary(childId, original, 'Record summary.')
  const record = lookupReplySummary(childId)
  assert.ok(record)
  assert.deepEqual(Object.keys(record).sort(), ['digest', 'length', 'summary'])
  assert.equal(record.digest, sha256(original))
  assert.equal(record.length, original.length)
  assert.equal(record.summary, 'Record summary.')
  assert.equal(JSON.stringify(record).includes('longer original answer'), false)

  rememberReplySummary(childId, 'New original.', 'New record summary.')
  const overwritten = lookupReplySummary(childId)
  assert.ok(overwritten)
  assert.equal(overwritten.digest, sha256('New original.'))
  assert.equal(overwritten.length, 'New original.'.length)
  assert.equal(overwritten.summary, 'New record summary.')

  assert.equal(forgetReplySummary(childId), true)
  assert.equal(lookupReplySummary(childId), undefined)
  assert.equal(forgetReplySummary(childId), false)
  const message = textMessage(noticeContent(['New original.']), { senderSessionId: childId })
  assert.equal(rewriteSubagentSettledMessage(message), null)
})

test('bounds the in-process table and evicts the least recently remembered session', () => {
  assert.equal(REPLY_SUMMARY_TABLE_LIMIT, 128)
  const prefix = 'evict-child-'
  for (let i = 0; i < REPLY_SUMMARY_TABLE_LIMIT; i++) {
    rememberReplySummary(`${prefix}${i}`, `Answer ${i}.`, `Summary ${i}.`)
  }
  assert.ok(lookupReplySummary(`${prefix}0`))

  // Re-remembering an existing session replaces its record and refreshes its position.
  rememberReplySummary(`${prefix}0`, 'Answer 0 refreshed.', 'Summary 0 refreshed.')
  rememberReplySummary(`${prefix}${REPLY_SUMMARY_TABLE_LIMIT}`, 'New answer.', 'New summary.')

  assert.ok(lookupReplySummary(`${prefix}0`))
  assert.ok(lookupReplySummary(`${prefix}${REPLY_SUMMARY_TABLE_LIMIT}`))
  assert.equal(lookupReplySummary(`${prefix}1`), undefined)

  const evicted = textMessage(noticeContent(['Answer 1.']), { senderSessionId: `${prefix}1` })
  assert.equal(rewriteSubagentSettledMessage(evicted), null)
  const retained = textMessage(noticeContent(['New answer.']), {
    senderSessionId: `${prefix}${REPLY_SUMMARY_TABLE_LIMIT}`,
  })
  const replaced = rewriteSubagentSettledMessage(retained)
  assert.ok(replaced)
  assert.deepEqual(replaced.content[2], { type: 'text', text: 'New summary.' })
})
