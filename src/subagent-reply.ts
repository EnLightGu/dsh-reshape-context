/**
 * In-process hand-off for compressed subagent closing replies.
 *
 * A child's successful reply summary is remembered under its session id with a
 * SHA-256 fingerprint and UTF-16 length of the original visible closing text.
 * When the parent's pre-step hook sees a `subagent-settled` notice, it calls
 * `rewriteSubagentSettledMessage(message)`:
 *
 * - `null` means pass the original message through untouched: not a
 *   subagent-settled user notice, no closing label/text, no remembered summary,
 *   fingerprint mismatch, or the closing text already equals the current summary
 *   (idempotent — never summarize an already summarized closing).
 * - Otherwise the returned `UserMessage` is a new object: `id`, `source` (same
 *   reference), and every other field are preserved. The header, the closing
 *   label, and the recognized tail are kept as-is; only the contiguous closing
 *   text blocks after the label are replaced with one
 *   `{ type: 'text', text: summary }` block. The input is never mutated.
 *
 * Fingerprint text convention: the closing text blocks are concatenated with no
 * separator (`''`), matching `textOf` in the engine and DSH's own streamed-text
 * fallback. Callers registering the child's final reply must pass that same
 * visible text as `originalText` (for multi-block replies, `join('')`).
 *
 * The closing label is kept verbatim (only its trim is matched) because it is
 * purely model-facing text and keeping it avoids breaking any marker parsing.
 *
 * Tail recognition is deliberately conservative:
 * - A label is the first text block whose trimmed text is exactly
 *   `Its closing message:`. Omission/no-closing notices have no such label and
 *   are left untouched.
 * - A structured-result tail is a text block starting with `Structured result:`
 *   at one of the final two content positions (last, or second-to-last when a
 *   diagnostic follows). Everything from that block onward is preserved
 *   verbatim. Searching the final positions keeps an earlier answer block that
 *   merely starts with the same phrase inside the closing region; a final answer
 *   block that itself starts with the phrase makes the fingerprint mismatch, so
 *   the original passes through.
 * - Without a structured-result tail, the final block is preserved as a
 *   diagnostic only when its trimmed text is a known local DSH diagnostic
 *   (`The user stopped this subagent.` or `Subagent failure (code: ...)`).
 *   Arbitrary provider-authored diagnostics are not guessed: they stay in the
 *   would-be closing region, fail the fingerprint check, and the notice passes
 *   through unchanged. `source.stopReason` is retained but not required to make
 *   this decision.
 * - Non-text blocks are never replaced; a non-text block after the label ends
 *   the closing region and starts the preserved tail. Everything from the tail
 *   start to the end of `content` is kept by reference.
 *
 * The table holds at most REPLY_SUMMARY_TABLE_LIMIT records; the oldest
 * remembered session is evicted first and re-remembering an existing session
 * refreshes its position. Only the digest, length and summary string are kept —
 * the original reply is never retained, and nothing is persisted across
 * processes.
 */

import { createHash } from 'node:crypto'
import type { ContentBlock, UserMessage } from '@deepseek-ai/dsh-llm'

/** Maximum number of remembered child summaries held in this process. */
export const REPLY_SUMMARY_TABLE_LIMIT = 128

const CLOSING_LABEL = 'Its closing message:'
const STRUCTURED_RESULT_PREFIX = 'Structured result:'
const USER_STOPPED_DIAGNOSTIC = 'The user stopped this subagent.'
const SUBAGENT_FAILURE_DIAGNOSTIC = /^Subagent failure \(code: [^\r\n]+\)$/u

/** What the in-process table retains for one child session. Never the full reply. */
export interface ReplySummaryRecord {
  /** Lower-case hex SHA-256 of the original visible closing text. */
  readonly digest: string
  /** Original text length in UTF-16 code units. */
  readonly length: number
  readonly summary: string
}

interface TextBlockShape {
  readonly type: 'text'
  readonly text: string
}

const replySummaries = new Map<string, ReplySummaryRecord>()

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function isTextBlock(block: unknown): block is TextBlockShape {
  if (typeof block !== 'object' || block === null) return false
  const candidate = block as { readonly type?: unknown; readonly text?: unknown }
  return candidate.type === 'text' && typeof candidate.text === 'string'
}

function isObviousDiagnostic(text: string): boolean {
  const trimmed = text.trim()
  return trimmed === USER_STOPPED_DIAGNOSTIC || SUBAGENT_FAILURE_DIAGNOSTIC.test(trimmed)
}

function settledSenderSessionId(source: unknown): string | undefined {
  if (typeof source !== 'object' || source === null) return undefined
  const candidate = source as { readonly kind?: unknown; readonly senderSessionId?: unknown }
  if (candidate.kind !== 'subagent-settled') return undefined
  const sessionId = candidate.senderSessionId
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined
}

/**
 * Remember a successful reply compression for one child session, replacing any
 * previous record for that session. Empty or whitespace-only `sessionId`,
 * `originalText` or `summary` is ignored without changing existing records.
 * The original text is hashed for matching and is not retained.
 */
export function rememberReplySummary(sessionId: string, originalText: string, summary: string): void {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) return
  if (typeof originalText !== 'string' || originalText.trim().length === 0) return
  if (typeof summary !== 'string' || summary.trim().length === 0) return
  const record: ReplySummaryRecord = Object.freeze({
    digest: sha256(originalText),
    length: originalText.length,
    summary,
  })
  // Delete first so overwriting an existing session also refreshes its order.
  replySummaries.delete(sessionId)
  replySummaries.set(sessionId, record)
  while (replySummaries.size > REPLY_SUMMARY_TABLE_LIMIT) {
    const oldest = replySummaries.keys().next()
    if (oldest.done === true) break
    replySummaries.delete(oldest.value)
  }
}

/**
 * Read the retained fingerprint/summary for a session (never the original
 * text). Returns `undefined` when the session has no remembered summary.
 */
export function lookupReplySummary(sessionId: string): ReplySummaryRecord | undefined {
  return replySummaries.get(sessionId)
}

/** Drop one remembered session; returns whether a record was removed. */
export function forgetReplySummary(sessionId: string): boolean {
  return replySummaries.delete(sessionId)
}

/**
 * Rewrite a parent `subagent-settled` user notice's closing text to the
 * remembered summary when its SHA-256 fingerprint and length both match.
 *
 * Returns the new message on replacement, or `null` when the original should
 * pass through unchanged (no summary, no closing, mismatch, already replaced,
 * or not a user-role `subagent-settled` notice). Never mutates `message`.
 */
export function rewriteSubagentSettledMessage(message: UserMessage): UserMessage | null {
  const raw: unknown = message
  if (typeof raw !== 'object' || raw === null) return null
  const candidate = raw as { readonly role?: unknown; readonly source?: unknown; readonly content?: unknown }
  if (candidate.role !== 'user') return null
  const sessionId = settledSenderSessionId(candidate.source)
  if (sessionId === undefined) return null
  const record = replySummaries.get(sessionId)
  if (record === undefined) return null
  if (!Array.isArray(candidate.content)) return null
  const content: readonly unknown[] = candidate.content

  const labelIndex = content.findIndex(block => isTextBlock(block) && block.text.trim() === CLOSING_LABEL)
  if (labelIndex < 0) return null

  const lastIndex = content.length - 1
  let tailStart = content.length
  // Prefer the structured-result block from the end, limited to the official
  // last/second-to-last positions so mid-answer text cannot truncate closing.
  for (let i = lastIndex; i >= Math.max(labelIndex + 1, lastIndex - 1); i--) {
    const block = content[i]
    if (isTextBlock(block) && block.text.startsWith(STRUCTURED_RESULT_PREFIX)) {
      tailStart = i
      break
    }
  }
  if (tailStart === content.length && lastIndex > labelIndex) {
    const last = content[lastIndex]
    if (isTextBlock(last) && isObviousDiagnostic(last.text)) tailStart = lastIndex
  }

  // Closing text is the contiguous run of text blocks directly after the label.
  // Any non-text block starts the preserved tail instead of being replaced.
  let closingEnd = labelIndex + 1
  while (closingEnd < tailStart && isTextBlock(content[closingEnd])) closingEnd += 1
  if (closingEnd === labelIndex + 1) return null

  const closingBlocks = content.slice(labelIndex + 1, closingEnd) as readonly TextBlockShape[]
  const closingText = closingBlocks.map(block => block.text).join('')
  if (closingText.length === 0 || closingText === record.summary) return null
  if (closingText.length !== record.length || sha256(closingText) !== record.digest) return null

  const replacement: ContentBlock = { type: 'text', text: record.summary }
  return {
    ...(raw as UserMessage),
    content: [
      ...(content.slice(0, labelIndex + 1) as readonly ContentBlock[]),
      replacement,
      ...(content.slice(closingEnd) as readonly ContentBlock[]),
    ],
  }
}
