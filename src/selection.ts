/**
 * Read-only answer-unit selection.
 *
 * DSH's own `selectCompactableRange` always selects the oldest compactable
 * prefix. The reshape contract is different: the transaction unit is exactly
 * the current turn's answer unit, and every earlier checkpoint and every
 * user/injected message stays visible.
 */

import {
  isCompactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction'
import type { AssistantMessage, Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Message } from '@deepseek-ai/dsh-llm'

export interface TurnRange {
  readonly turn: number
  /** Inclusive endpoints in the current surface. */
  readonly start: SessionSeq
  readonly end: SessionSeq
  readonly startIdx: number
  readonly endIdx: number
  readonly shadowedSeqs: readonly SessionSeq[]
}

/**
 * Tool results totaling this many trimmed UTF-16 units merit compression
 * even when the final answer itself is below the short-reply floor. The
 * threshold is a plain character floor; normal DSH tool results are text.
 */
export const LARGE_TOOL_RESULT_MIN_CHARS = 2000

// Keep the selection gate and the short-echo check on the same evidence.
export function hasLargeToolEvidence(messages: Iterable<Message>): boolean {
  let total = 0
  for (const message of messages) {
    if (message.role !== 'tool') continue
    const text = message.content.map(block => block.type === 'text' ? block.text : '').join('')
    total += text.trim().length
    if (total >= LARGE_TOOL_RESULT_MIN_CHARS) return true
  }
  return false
}

export type RangeRejection =
  | 'system_head_protected'
  | 'unbalanced_tool_pair'
  | 'not_current_surface_suffix'
  | 'range_changed'

function isTurnStart(event: SessionEvent, turn: number): boolean {
  return event.type === 'turn/start' && event.data.turn === turn
}

/**
 * DSH protects a `system/message` at surface node 0, no matter when it was
 * appended. In a real session the initial system prompt is written after
 * `turn/start`, inside the first turn, so a plain "seq newer than the turn
 * boundary" suffix includes it. Mirror DSH's own range selector: never put
 * that head node inside a reshape range.
 */
function isSystemHead(
  session: Session,
  events: readonly SessionEvent[],
): boolean {
  const headSeq = session.surface.nodes[0]
  if (headSeq === undefined) return false
  return events.some(event => event.seq === headSeq && event.type === 'system/message')
}

function rangeFromSuffix(
  nodes: readonly SessionSeq[],
  turn: number,
  startIdx: number,
): TurnRange | null {
  if (startIdx < 0 || startIdx >= nodes.length) return null
  const shadowedSeqs = nodes.slice(startIdx)
  if (shadowedSeqs.length === 0) return null
  return {
    turn,
    start: shadowedSeqs[0]!,
    end: shadowedSeqs[shadowedSeqs.length - 1]!,
    startIdx,
    endIdx: nodes.length - 1,
    shadowedSeqs,
  }
}

/**
 * Find the first surface index that belongs to the turn ending at `boundary`.
 *
 * The surface is not globally seq-ordered. DSH may replace the system head at
 * node 0 with a fresh seq during a later turn, so the head must be skipped by
 * position before checking the append-ordered remainder. Earlier checkpoint
 * nodes stay behind that head and must never be pulled into the new range.
 */
function currentTurnStartIndex(
  session: Session,
  events: readonly SessionEvent[],
  boundary: SessionSeq,
  turn: number,
): number {
  const nodes = session.surface.nodes
  let startIdx = isSystemHead(session, events) ? 1 : 0
  while (startIdx < nodes.length && nodes[startIdx]! <= boundary) startIdx += 1
  for (let index = startIdx; index < nodes.length; index += 1) {
    if (nodes[index]! <= boundary) {
      throw new Error(
        `reshape-context: surface order is not append-ordered after turn ${turn} boundary seq ${boundary}`,
      )
    }
  }
  return startIdx
}

function hasVisibleAssistantText(message: AssistantMessage): boolean {
  return message.content.some(block => block.type === 'text' && block.text.trim().length > 0)
}

/**
 * Select the current turn's answer unit: the visible final assistant reply,
 * plus (when the turn used tools) every assistant/tool node after the last
 * user message that leads to it. A turn without tools stays a single-node
 * final-reply range. User/injected messages are hard boundaries and are never
 * included.
 *
 * The tail must still be the current turn's visible final assistant reply, or
 * a committed compaction checkpoint that already replaced the answer unit.
 * Anything else (a trailing user message, an orphan tool result, hidden-only
 * assistant output) returns null rather than pulling an earlier answer in.
 */
function answerRangeAfterBoundary(
  session: Session,
  events: readonly SessionEvent[],
  boundary: SessionSeq,
  turn: number,
): TurnRange | null {
  const nodes = session.surface.nodes
  const startIdx = currentTurnStartIndex(session, events, boundary, turn)
  if (startIdx >= nodes.length) return null

  const single = rangeFromSuffix(nodes, turn, nodes.length - 1)
  if (single === null) return null
  const seq = single.shadowedSeqs[0]!
  const event = events.find(candidate => candidate.seq === seq)
  if (event === undefined) return null

  // A committed compaction leaves one checkpoint user message at the surface
  // tail: the replaced answer unit (earlier turn nodes stay in place).
  // Returning that single-node range keeps the existing
  // isCompactedCheckpointRange gate able to report already_compacted instead
  // of summarizing checkpoint text.
  if (isCompactedCheckpointRange(events, single)) return single

  // Boundary membership alone is not enough when a stale caller asks for an
  // older turn whose surface suffix now ends in a later turn's reply. The
  // assistant event records its own turn, so never relabel it as another turn.
  if (event.type !== 'assistant/message' || event.data.turn !== turn) return null
  // Use the live projected message: projections may replace the text without
  // changing the durable event or the surface node.
  const message = session.deriveEventMessage(event)
  if (message === null || message.role !== 'assistant' || !hasVisibleAssistantText(message)) return null

  // Keep the established single-node reply range when there is no tool result
  // to include. This preserves direct reply compression for the ordinary
  // question/answer turn and its short-reply floor.
  let hasToolResult = false
  let answerStartIdx = startIdx
  for (let index = nodes.length - 2; index >= startIdx; index -= 1) {
    const seq = nodes[index]!
    const candidate = events.find(item => item.seq === seq)
    if (candidate === undefined) return single
    if (candidate.type === 'user/message') {
      answerStartIdx = index + 1
      break
    }
    if (candidate.type !== 'assistant/message' && candidate.type !== 'tool/result') return single
    if (candidate.type === 'tool/result') hasToolResult = true
  }
  if (!hasToolResult) return single
  return rangeFromSuffix(nodes, turn, answerStartIdx)
}

/**
 * Select the answer unit for the given open turn. This is the only compression
 * scope used by turn-end, previews, candidates and manual compaction. Returns
 * null when the turn has no start boundary, no surface content, or a tail that
 * is not a visible assistant reply (or a committed compaction checkpoint).
 */
export function selectCurrentReplyRange(
  session: Session,
  events: readonly SessionEvent[],
  turn: number,
): TurnRange | null {
  let boundary: SessionSeq | null = null
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (isTurnStart(events[index]!, turn)) {
      boundary = events[index]!.seq
      break
    }
  }
  if (boundary === null) return null
  return answerRangeAfterBoundary(session, events, boundary, turn)
}

/**
 * Apply the same answer-unit rule to the latest `turn/start` in the log.
 * No turn means null, and the latest turn is never skipped in favor of an
 * earlier one when its tail does not qualify.
 */
export function selectLatestReplyRange(
  session: Session,
  events: readonly SessionEvent[],
): TurnRange | null {
  let boundary: SessionSeq | null = null
  let turn: number | null = null
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    if (event.type === 'turn/start') {
      boundary = event.seq
      turn = event.data.turn
      break
    }
  }
  if (boundary === null || turn === null) return null
  return answerRangeAfterBoundary(session, events, boundary, turn)
}

/**
 * True when the latest-turn suffix is already exactly one reshape checkpoint.
 * That is the idempotency signal for a second `/compact`.
 */
export function isCompactedCheckpointRange(
  events: readonly SessionEvent[],
  range: TurnRange,
): boolean {
  if (range.shadowedSeqs.length !== 1) return false
  const event = events.find(candidate => candidate.seq === range.shadowedSeqs[0])
  return event?.type === 'user/message' && isCompactCheckpointSource(event.data.source)
}

/**
 * Cheap, read-only eligibility gate used before opening a transaction. The
 * authoritative checks still happen inside `compactSurfaceRegion`; this only
 * avoids emitting a failed compaction/start for predictable rejections.
 */
export function checkTurnRange(
  session: Session,
  range: TurnRange,
): RangeRejection | null {
  const nodes = session.surface.nodes
  if (
    range.startIdx < 0
    || range.endIdx >= nodes.length
    || range.startIdx > range.endIdx
    || range.shadowedSeqs.length !== range.endIdx - range.startIdx + 1
  ) {
    return 'range_changed'
  }
  for (let index = range.startIdx; index <= range.endIdx; index += 1) {
    if (nodes[index] !== range.shadowedSeqs[index - range.startIdx]) return 'range_changed'
  }
  if (range.endIdx !== nodes.length - 1) return 'not_current_surface_suffix'
  if (range.startIdx === 0 && nodes[0] !== undefined) {
    // Existing Session history read; migration deferred.
    // oxlint-disable-next-line typescript/no-deprecated
    if (session.eventAt(nodes[0])?.type === 'system/message') return 'system_head_protected'
  }

  try {
    if (!toolPairingBalancedBefore(session, range.start)) return 'unbalanced_tool_pair'
    if (!toolPairingBalancedAfter(session, range.end)) return 'unbalanced_tool_pair'
  } catch {
    return 'range_changed'
  }
  return null
}
