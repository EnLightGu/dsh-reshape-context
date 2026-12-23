/**
 * Read-only context display derived from the committed session log.
 *
 * The projection keeps a bounded textual excerpt per surface node, never the
 * model's hidden reasoning blocks. It also retains the exact nodes replaced by
 * the latest summarization so the UI can show before/after without consulting
 * private plugin memory. A preview is deliberately not stored here: it has no
 * committed events and reaches the requesting UI only through its command.
 */

import { z } from 'zod'
import type { SessionEvent, SessionHeader, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'

export const RESHAPE_INSPECTOR_PROJECTION = 'reshapeContextInspector' as const
// Version 3: bump over 0.15's v2 because the fold semantics changed to ignore
// passive DeepSeek delivery watermarks during a running attempt. Keeping v2
// would restore an already-persisted false-interrupted projection forever.
export const INSPECTOR_STATE_VERSION = 3

/** Bounds projection state and cross-client payload; the durable log remains authoritative. */
export const INSPECTOR_NODE_CHAR_LIMIT = 6000
export const INSPECTOR_SUMMARY_CHAR_LIMIT = 16000

export type InspectorNodeCategory =
  | 'system'
  | 'user'
  | 'assistant'
  | 'tool'
  | 'context'
  | 'checkpoint'
  | 'other'

export interface InspectorNode {
  readonly seq: number
  readonly category: InspectorNodeCategory
  /** Source class only (user, runtime-context, compact-checkpoint, ...), never source payload. */
  readonly sourceKind: string | null
  readonly chars: number
  readonly text: string
  readonly truncated: boolean
  /** Number of model reasoning characters intentionally omitted from display. */
  readonly hiddenReasoningChars: number
  /** Distinct display block kinds seen in the source message. */
  readonly blockTypes: readonly string[]
}

export interface InspectorCompaction {
  readonly compactionId: string
  readonly summarySeq: number
  readonly replacementSeq: number
  readonly provider: string
  readonly model: string
  /** Fixed-heuristic price of the replaced span, as committed in compaction/summary. */
  readonly shadowedTokens: number
  /** The exact surface nodes shadowed by the latest replacement, in surface order. */
  readonly before: readonly InspectorNode[]
  readonly after: InspectorNode
}

export type InspectorAttemptTrigger = 'automatic' | 'manual' | 'unknown'
export type InspectorAttemptStatus = 'running' | 'succeeded' | 'failed' | 'interrupted'
export type InspectorAttemptReason =
  | 'timeout' | 'cancelled' | 'summary_truncated' | 'checkpoint_invalid'
  | 'summary_failed' | 'summary_not_smaller' | 'staged_budget_exhausted'
  | 'changed' | 'busy' | 'failed' | 'interrupted'

/** Numeric usage only: never provider output or response identifiers. */
export interface InspectorAttemptUsage {
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly totalTokens: number | null
  readonly cacheReadTokens: number | null
}

/**
 * Diagnostics folded from the committed compaction lifecycle. This deliberately
 * contains no error string, summary body or raw provider output: only bounded
 * classifications and numeric metadata. A started transaction can remain
 * `running` until its close event; an unrelated later event turns it into
 * `interrupted` without pretending that the original span was restored.
 */
export interface InspectorAttempt {
  readonly compactionId: string | null
  readonly trigger: InspectorAttemptTrigger
  readonly status: InspectorAttemptStatus
  readonly startedSeq: number | null
  readonly startedAtMs: number | null
  readonly finishedSeq: number | null
  readonly elapsedMs: number | null
  readonly reason: InspectorAttemptReason | null
  /** Parsed provider idle timeout in milliseconds, when the error exposed one. */
  readonly timeoutMs: number | null
  readonly provider: string | null
  readonly model: string | null
  readonly summaryChars: number | null
  readonly shadowedTokens: number | null
  readonly shadowedNodes: number | null
  readonly maxTokens: number | null
  readonly usage: InspectorAttemptUsage | null
  readonly replacementSeq: number | null
}

interface PendingReplacement {
  readonly kind: 'summary' | 'prune'
  readonly shadowedSeqs: readonly number[]
  readonly compactionId: string | null
  readonly summarySeq: number | null
  readonly shadowedTokens: number
  readonly provider: string
  readonly model: string
}

export interface ReshapeContextInspectorView {
  readonly version: 3
  /** Active model-visible surface, including a visible checkpoint as the replacement node. */
  readonly surface: readonly InspectorNode[]
  readonly lastCompaction: InspectorCompaction | null
  readonly totalCompactions: number
  /** Fold-internal handoff between compaction/summary and the adjacent replace. */
  readonly pending: PendingReplacement | null
  /** Latest started summary transaction, including its persisted end status. */
  readonly lastAttempt: InspectorAttempt | null
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    reshapeContextInspector: SessionProjectionSummaryExcluded<ReshapeContextInspectorView>
  }
}

const nodeSchema = z.object({
  seq: z.number().int().nonnegative(),
  category: z.union([
    z.literal('system'), z.literal('user'), z.literal('assistant'), z.literal('tool'),
    z.literal('context'), z.literal('checkpoint'), z.literal('other'),
  ]),
  sourceKind: z.string().nullable(),
  chars: z.number().int().nonnegative(),
  text: z.string(),
  truncated: z.boolean(),
  hiddenReasoningChars: z.number().int().nonnegative(),
  blockTypes: z.array(z.string()),
})

const pendingSchema = z.object({
  kind: z.union([z.literal('summary'), z.literal('prune')]),
  shadowedSeqs: z.array(z.number().int().nonnegative()),
  compactionId: z.string().nullable(),
  summarySeq: z.number().int().nonnegative().nullable(),
  shadowedTokens: z.number().nonnegative(),
  provider: z.string(),
  model: z.string(),
})

const compactionSchema = z.object({
  compactionId: z.string(),
  summarySeq: z.number().int().nonnegative(),
  replacementSeq: z.number().int().nonnegative(),
  provider: z.string(),
  model: z.string(),
  shadowedTokens: z.number().nonnegative(),
  before: z.array(nodeSchema),
  after: nodeSchema,
})

const attemptUsageSchema = z.object({
  inputTokens: z.number().nonnegative().nullable(),
  outputTokens: z.number().nonnegative().nullable(),
  totalTokens: z.number().nonnegative().nullable(),
  cacheReadTokens: z.number().nonnegative().nullable(),
})

const attemptSchema = z.object({
  compactionId: z.string().nullable(),
  trigger: z.union([z.literal('automatic'), z.literal('manual'), z.literal('unknown')]),
  status: z.union([
    z.literal('running'), z.literal('succeeded'), z.literal('failed'), z.literal('interrupted'),
  ]),
  startedSeq: z.number().int().nonnegative().nullable(),
  startedAtMs: z.number().nonnegative().nullable(),
  finishedSeq: z.number().int().nonnegative().nullable(),
  elapsedMs: z.number().nonnegative().nullable(),
  reason: z.union([
    z.literal('timeout'), z.literal('cancelled'), z.literal('summary_truncated'),
    z.literal('checkpoint_invalid'), z.literal('summary_failed'), z.literal('summary_not_smaller'),
    z.literal('staged_budget_exhausted'), z.literal('changed'), z.literal('busy'),
    z.literal('failed'), z.literal('interrupted'),
  ]).nullable(),
  timeoutMs: z.number().nonnegative().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  summaryChars: z.number().int().nonnegative().nullable(),
  shadowedTokens: z.number().nonnegative().nullable(),
  shadowedNodes: z.number().int().nonnegative().nullable(),
  maxTokens: z.number().nonnegative().nullable(),
  usage: attemptUsageSchema.nullable(),
  replacementSeq: z.number().int().nonnegative().nullable(),
})

export const inspectorStateSchema = z.object({
  version: z.literal(3),
  surface: z.array(nodeSchema),
  lastCompaction: compactionSchema.nullable(),
  totalCompactions: z.number().int().nonnegative(),
  pending: pendingSchema.nullable(),
  lastAttempt: attemptSchema.nullable(),
})

export function initialInspectorState(): ReshapeContextInspectorView {
  return {
    version: 3,
    surface: [],
    lastCompaction: null,
    totalCompactions: 0,
    pending: null,
    lastAttempt: null,
  }
}

type LooseRecord = Record<string, unknown>

function record(value: unknown): LooseRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as LooseRecord
    : {}
}

function nonNegativeInteger(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

function nonNegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function eventTimeMs(event: SessionEvent): number | null {
  const value = (event as unknown as { time?: unknown }).time
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function attemptUsage(value: unknown): InspectorAttemptUsage | null {
  const raw = record(value)
  const keys = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens'] as const
  if (!keys.some(key => nonNegativeNumber(raw[key]) !== null)) return null
  return {
    inputTokens: nonNegativeNumber(raw.inputTokens),
    outputTokens: nonNegativeNumber(raw.outputTokens),
    totalTokens: nonNegativeNumber(raw.totalTokens),
    cacheReadTokens: nonNegativeNumber(raw.cacheReadTokens),
  }
}

function summaryTextChars(value: unknown): number | null {
  if (!Array.isArray(value)) return null
  let chars = 0
  let foundText = false
  for (const raw of value) {
    const block = record(raw)
    if (block.type !== 'text' || typeof block.text !== 'string') continue
    foundText = true
    chars += block.text.length
  }
  return foundText ? chars : null
}

/**
 * Turn a committed compaction error into a small, safe diagnostic. The raw
 * error can include provider text and is intentionally never copied into the
 * projection or the browser payload.
 */
export function classifyAttemptError(error: unknown): {
  readonly reason: InspectorAttemptReason
  readonly timeoutMs: number | null
} {
  const text = typeof error === 'string'
    ? error
    : error instanceof Error ? error.message : String(error ?? '')
  const timeout = text.match(/(?:timeout|timed out)(?:\s+after\s+|\s*[:=]?\s*)(\d+)\s*ms/i)
  if (/timeout|timed out/i.test(text)) {
    return { reason: 'timeout', timeoutMs: timeout ? Number(timeout[1]) : null }
  }
  if (/abort|cancel/i.test(text)) return { reason: 'cancelled', timeoutMs: null }
  if (/staged summary call budget exhausted|maxStagedCalls=/i.test(text)) {
    return { reason: 'staged_budget_exhausted', timeoutMs: null }
  }
  if (/MAX_TOKENS|max[_ -]?tokens|output (?:token )?limit|truncat/i.test(text)) {
    return { reason: 'summary_truncated', timeoutMs: null }
  }
  if (/not smaller than (?:the )?shadowed|summary is not smaller/i.test(text)) {
    return { reason: 'summary_not_smaller', timeoutMs: null }
  }
  if (/surface changed|no longer a valid replacement target|selected span (?:changed|was rewritten)/i.test(text)) {
    return { reason: 'changed', timeoutMs: null }
  }
  if (/already an active compaction|compaction (?:is )?already (?:active|in progress)|compaction.*\bbusy\b/i.test(text)) {
    return { reason: 'busy', timeoutMs: null }
  }
  if (/checkpoint|schema|structured summary|format|JSON/i.test(text)) {
    return { reason: 'checkpoint_invalid', timeoutMs: null }
  }
  if (/summary/i.test(text)) return { reason: 'summary_failed', timeoutMs: null }
  return { reason: 'failed', timeoutMs: null }
}

function attemptFromStart(event: SessionEvent, data: LooseRecord): InspectorAttempt {
  const turn = data.turn
  return {
    compactionId: smallKind(data.compactionId),
    trigger: typeof turn === 'number' ? 'automatic' : turn === null ? 'manual' : 'unknown',
    status: 'running',
    startedSeq: Number(event.seq),
    startedAtMs: eventTimeMs(event),
    finishedSeq: null,
    elapsedMs: null,
    reason: null,
    timeoutMs: null,
    provider: null,
    model: null,
    summaryChars: null,
    shadowedTokens: null,
    shadowedNodes: null,
    maxTokens: null,
    usage: null,
    replacementSeq: null,
  }
}

function interruptedAttempt(attempt: InspectorAttempt): InspectorAttempt {
  return {
    ...attempt,
    status: 'interrupted',
    reason: 'interrupted',
    finishedSeq: null,
    elapsedMs: null,
  }
}

function smallKind(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 80) : null
}

function categoryOf(role: string | null, sourceKind: string | null): InspectorNodeCategory {
  if (sourceKind === 'compact-checkpoint') return 'checkpoint'
  if (role === 'assistant') return 'assistant'
  if (role === 'system') return 'system'
  if (role === 'tool' || (sourceKind !== null && /tool|function.result/i.test(sourceKind))) return 'tool'
  if (role === 'user') return sourceKind === null || sourceKind === 'user' ? 'user' : 'context'
  return 'other'
}

function displayText(value: unknown, limit: number): {
  text: string
  chars: number
  truncated: boolean
  hiddenReasoningChars: number
  blockTypes: string[]
} {
  const blocks = Array.isArray(value) ? value : typeof value === 'string' ? [{ type: 'text', text: value }] : []
  const parts: string[] = []
  const blockTypes = new Set<string>()
  let chars = 0
  let included = 0
  let hiddenReasoningChars = 0
  const append = (text: string): void => {
    chars += text.length
    if (included >= limit) return
    const remaining = limit - included
    const slice = text.slice(0, remaining)
    parts.push(slice)
    included += slice.length
  }
  for (const raw of blocks) {
    const block = record(raw)
    const type = nonEmpty(block.type, 'unknown')
    blockTypes.add(type.slice(0, 32))
    if (type === 'reasoning') {
      hiddenReasoningChars += typeof block.text === 'string' ? block.text.length : 0
      continue
    }
    if (type === 'text') {
      append(typeof block.text === 'string' ? block.text : '')
      continue
    }
    if (type === 'image') {
      append('[图片]')
      continue
    }
    if (type === 'tool-call' || type === 'tool_use' || type === 'toolCall') {
      const name = nonEmpty(block.name ?? block.toolName, 'tool')
      const input = block.arguments ?? block.input ?? block.args
      let encoded = ''
      try {
        encoded = typeof input === 'string' ? input : JSON.stringify(input ?? {})
      } catch {
        encoded = '[无法序列化]'
      }
      append(`\n[工具调用 ${name}] ${encoded}`)
      continue
    }
    if (typeof block.text === 'string') {
      append(`\n[${type}]\n${block.text}`)
      continue
    }
    append(`\n[${type}]`)
  }
  return { text: parts.join(''), chars, truncated: chars > limit, hiddenReasoningChars, blockTypes: [...blockTypes] }
}

function nonEmpty(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback
}

/** Build a display node from the same event/message shapes the surface renders. */
export function inspectorNodeFromEvent(event: SessionEvent): InspectorNode {
  const data = record((event as unknown as { data?: unknown }).data)
  const message = record(data.message)
  const source = record(data.source)
  const role = smallKind(data.role ?? message.role)
  const sourceKind = smallKind(source.kind)
  const content = data.content ?? message.content
  const limit = sourceKind === 'compact-checkpoint' ? INSPECTOR_SUMMARY_CHAR_LIMIT : INSPECTOR_NODE_CHAR_LIMIT
  let shown = displayText(content, limit)
  if (shown.chars === 0 && data.content === undefined && content === undefined) {
    shown = displayText(`[${String((event as unknown as { type?: unknown }).type ?? 'event')}]`, limit)
  }
  return {
    seq: Number((event as unknown as { seq: number }).seq),
    category: categoryOf(role, sourceKind),
    sourceKind,
    chars: shown.chars,
    text: shown.text,
    truncated: shown.truncated,
    hiddenReasoningChars: shown.hiddenReasoningChars,
    blockTypes: shown.blockTypes,
  }
}

/**
 * Return the complete model-visible text of one original message event without
 * the inspector's display bound. Hidden reasoning is still counted and omitted.
 * Used only by the explicit recall tool; the inspector projection stays bounded.
 */
export function fullInspectorVisibleText(event: SessionEvent): {
  readonly text: string
  readonly chars: number
  readonly hiddenReasoningChars: number
  readonly blockTypes: readonly string[]
} {
  const data = record((event as unknown as { data?: unknown }).data)
  const message = record(data.message)
  const content = data.content ?? message.content
  return displayText(content, Number.MAX_SAFE_INTEGER)
}

function shadowedSeqs(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((seq): seq is number => typeof seq === 'number' && Number.isFinite(seq))
    : []
}

function surfaceOp(event: SessionEvent): unknown {
  return (event as unknown as { surfaceOp?: unknown }).surfaceOp
}

/**
 * Pure fold over committed events. Unrelated events return the same object so
 * the framework's snapshot and publication caches do nothing.
 */
export function applyInspectorEvent(
  state: ReshapeContextInspectorView,
  event: SessionEvent,
): ReshapeContextInspectorView {
  const data = record((event as unknown as { data?: unknown }).data)
  // The installed DeepSeek adapter appends this upload watermark after HTTP 2xx
  // and before consuming the SSE body. A successful native-cloud summary call
  // therefore emits it *inside* its own compaction lifecycle. It is passive
  // delivery bookkeeping, not a new turn or surface activity; treating it as
  // "unrelated" would turn the still-running attempt into interrupted and lose
  // the later startedSeq/trigger/elapsed fields even when the summary succeeds.
  // The plugin is typechecked without the optional DeepSeek session-log
  // package's module augmentation, so compare its runtime event name as text.
  if (String(event.type) === 'session-log-deepseek/delivery-accepted') return state
  if (event.type === 'compaction/start') {
    return { ...state, pending: null, lastAttempt: attemptFromStart(event, data) }
  }
  if (event.type === 'compaction/summary') {
    const seqs = shadowedSeqs(data.shadowedSeqs)
    const active = state.lastAttempt?.status === 'running' ? state.lastAttempt : null
    const base: InspectorAttempt = active === null
      ? {
          compactionId: smallKind(data.compactionId),
          trigger: 'unknown',
          status: 'running',
          startedSeq: null,
          startedAtMs: null,
          finishedSeq: null,
          elapsedMs: null,
          reason: null,
          timeoutMs: null,
          provider: null,
          model: null,
          summaryChars: null,
          shadowedTokens: null,
          shadowedNodes: null,
          maxTokens: null,
          usage: null,
          replacementSeq: null,
        }
      : active
    const attempt: InspectorAttempt = {
      ...base,
      compactionId: base.compactionId ?? smallKind(data.compactionId),
      status: 'running',
      reason: null,
      timeoutMs: null,
      provider: smallKind(data.provider),
      model: smallKind(data.model),
      summaryChars: summaryTextChars(data.summary),
      shadowedTokens: nonNegativeNumber(data.shadowedTokenCount),
      shadowedNodes: Array.isArray(data.shadowedSeqs) ? seqs.length : null,
      maxTokens: nonNegativeNumber(data.maxTokens),
      usage: attemptUsage(data.usage),
    }
    return {
      ...state,
      pending: {
        kind: 'summary',
        shadowedSeqs: seqs,
        compactionId: smallKind(data.compactionId),
        summarySeq: Number(event.seq),
        shadowedTokens: nonNegativeInteger(data.shadowedTokenCount),
        provider: nonEmpty(data.provider, 'unknown'),
        model: nonEmpty(data.model, 'unknown'),
      },
      lastAttempt: attempt,
    }
  }
  if (event.type === 'compaction/prune') {
    const lastAttempt = state.lastAttempt?.status === 'running'
      ? interruptedAttempt(state.lastAttempt) : state.lastAttempt
    return {
      ...state,
      pending: {
        kind: 'prune',
        shadowedSeqs: shadowedSeqs(data.shadowedSeqs),
        compactionId: null,
        summarySeq: null,
        shadowedTokens: nonNegativeInteger(data.shadowedTokenCount),
        provider: '',
        model: '',
      },
      lastAttempt,
    }
  }
  if (event.type === 'compaction/end') {
    const active = state.lastAttempt?.status === 'running' ? state.lastAttempt : null
    const compactionId = smallKind(data.compactionId)
    const failed = (typeof data.error === 'string' && data.error.length > 0)
      || data.error !== undefined || data.status === 'error'
    const diagnostic = failed ? classifyAttemptError(data.error ?? data.status ?? 'failed') : null
    const base: InspectorAttempt = active ?? {
      compactionId,
      trigger: 'unknown',
      status: 'running',
      startedSeq: null,
      startedAtMs: null,
      finishedSeq: null,
      elapsedMs: null,
      reason: null,
      timeoutMs: null,
      provider: null,
      model: null,
      summaryChars: null,
      shadowedTokens: null,
      shadowedNodes: null,
      maxTokens: null,
      usage: null,
      replacementSeq: null,
    }
    const finishedAt = eventTimeMs(event)
    const elapsedMs = base.startedAtMs !== null && finishedAt !== null && finishedAt >= base.startedAtMs
      ? finishedAt - base.startedAtMs : null
    return {
      ...state,
      pending: null,
      lastAttempt: {
        ...base,
        compactionId: base.compactionId ?? compactionId,
        status: failed ? 'failed' : 'succeeded',
        finishedSeq: Number(event.seq),
        elapsedMs,
        reason: diagnostic?.reason ?? null,
        timeoutMs: diagnostic?.timeoutMs ?? null,
      },
    }
  }

  const op = surfaceOp(event)
  if (op === 'append') {
    const base = state.pending === null ? state : { ...state, pending: null }
    const lastAttempt = base.lastAttempt?.status === 'running'
      ? interruptedAttempt(base.lastAttempt) : base.lastAttempt
    return { ...base, lastAttempt, surface: [...base.surface, inspectorNodeFromEvent(event)] }
  }
  if (op !== null && typeof op === 'object' && record(op).op === 'replace') {
    const node = inspectorNodeFromEvent(event)
    const pending = state.pending
    const oldSeqs = pending?.shadowedSeqs ?? []
    let replaced: readonly InspectorNode[]
    let remaining: readonly InspectorNode[]
    let firstReplacedIndex: number
    if (pending !== null && oldSeqs.length > 0) {
      // compaction/summary names the exact shadowed nodes; authoritative even
      // when a surface endpoint was itself produced by an earlier replacement.
      replaced = state.surface.filter(entry => oldSeqs.includes(entry.seq))
      firstReplacedIndex = state.surface.findIndex(entry => entry.seq === replaced[0]?.seq)
      remaining = state.surface.filter(entry => !oldSeqs.includes(entry.seq))
    } else {
      // A plain replacement (for example a refreshed system head) carries
      // surface positions as seq endpoints. Resolve both endpoints in surface
      // order before removing the inclusive slice.
      const startIndex = state.surface.findIndex(entry => entry.seq === record(op).startSeq)
      const endIndex = state.surface.findIndex(entry => entry.seq === record(op).endSeq)
      if (startIndex >= 0 && endIndex >= 0) {
        const low = Math.min(startIndex, endIndex)
        const high = Math.max(startIndex, endIndex)
        replaced = state.surface.slice(low, high + 1)
        firstReplacedIndex = low
        remaining = [...state.surface.slice(0, low), ...state.surface.slice(high + 1)]
      } else {
        replaced = []
        firstReplacedIndex = -1
        remaining = state.surface
      }
    }
    const insertAt = firstReplacedIndex >= 0 ? Math.min(firstReplacedIndex, remaining.length) : remaining.length
    const surface = [...remaining.slice(0, insertAt), node, ...remaining.slice(insertAt)]
    if (pending?.kind === 'summary' && pending.compactionId !== null && pending.summarySeq !== null && replaced.length > 0) {
      const lastAttempt = state.lastAttempt?.status === 'running'
        ? { ...state.lastAttempt, replacementSeq: Number(event.seq) }
        : state.lastAttempt
      return {
        version: 3,
        surface,
        lastCompaction: {
          compactionId: pending.compactionId,
          summarySeq: pending.summarySeq,
          replacementSeq: Number(event.seq),
          provider: pending.provider,
          model: pending.model,
          shadowedTokens: pending.shadowedTokens,
          before: replaced,
          after: node,
        },
        totalCompactions: state.totalCompactions + 1,
        pending: null,
        lastAttempt,
      }
    }
    const lastAttempt = state.lastAttempt?.status === 'running'
      ? interruptedAttempt(state.lastAttempt) : state.lastAttempt
    return { ...state, surface, pending: null, lastAttempt }
  }
  const pending = state.pending !== null ? null : state.pending
  const lastAttempt = state.lastAttempt?.status === 'running'
    ? interruptedAttempt(state.lastAttempt) : state.lastAttempt
  if (pending === state.pending && lastAttempt === state.lastAttempt) return state
  return { ...state, pending, lastAttempt }
}

export const reshapeInspectorProjection = {
  key: RESHAPE_INSPECTOR_PROJECTION,
  stateSchema: inspectorStateSchema as unknown as z.ZodType<ReshapeContextInspectorView>,
  init(_header: SessionHeader, _inheritedEventCount: unknown) {
    return initialInspectorState()
  },
  apply: applyInspectorEvent,
  stateVersion: INSPECTOR_STATE_VERSION,
  wire: {
    viewSchema: inspectorStateSchema as unknown as z.ZodType<ReshapeContextInspectorView>,
    view: (state: ReshapeContextInspectorView) => state,
    summary: false as const,
  },
}

// Keep the imported session seq type tied to the JSON number shape exposed to the client.
export type InspectorSessionSeq = SessionSeq
