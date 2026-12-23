/**
 * Reshape review state for the conversation sidebar.
 *
 * This is deliberately separate from the read-only inspector projection. The
 * sidebar needs to remember a manual candidate (so review survives a refresh)
 * and explicit review decisions. Those records are declared ignorable plugin
 * records: they never become model-visible messages or change the surface.
 * The inspector's stateVersion 3 contract is untouched.
 */

import { z } from 'zod'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'

export const RESHAPE_SIDEBAR_PROJECTION = 'reshapeContextSidebar' as const
export const RESHAPE_SIDEBAR_RECORD = 'plugin:reshape-context/sidebar' as const
export const SIDEBAR_STATE_VERSION = 1
export const SIDEBAR_HISTORY_LIMIT = 16
export const SIDEBAR_CANDIDATE_CHAR_LIMIT = 96_000

const boundedText = z.string().min(1).max(256)
const reasonSchema = z.string().regex(/^[a-z][a-z0-9_]{0,59}$/u)
const seqSchema = z.number().int().nonnegative()
const countSchema = z.number().int().nonnegative()
const timingSchema = { elapsedMs: countSchema.optional(), startedAtMs: countSchema.optional() }
const diagnosticSchema = {
  provider: boundedText.optional(),
  model: boundedText.optional(),
  shadowedNodes: countSchema.optional(),
  summaryChars: countSchema.optional(),
  surfaceTokensBefore: countSchema.optional(),
  surfaceTokensAfter: countSchema.optional(),
}

/**
 * Everything needed to re-create the exact framed checkpoint on adoption.
 * rawOutput is intentionally not retained: it is not needed for review or the
 * transaction and can contain provider chatter unrelated to the checkpoint.
 */
export const sidebarCandidateSchema = z.object({
  startSeq: seqSchema,
  endSeq: seqSchema,
  shadowedSeqs: z.array(seqSchema).max(100_000),
  shadowedTokenCount: countSchema,
  shadowedRouteTokenCount: countSchema,
  framedSummaryTokenCount: countSchema,
  summary: z.array(z.unknown()).min(1).max(512),
  provider: boundedText,
  model: boundedText,
  maxTokens: countSchema.optional(),
  usage: z.record(z.string(), z.unknown()).optional(),
})

export type SidebarCandidate = z.infer<typeof sidebarCandidateSchema>

const attemptBase = {
  version: z.literal(1),
  kind: z.literal('attempt'),
  attemptId: z.string().min(1).max(96),
  mode: z.enum(['auto', 'manual']),
  turn: z.number().int().nonnegative().nullable(),
  ...timingSchema,
  ...diagnosticSchema,
}

export const sidebarRecordSchema = z.discriminatedUnion('state', [
  z.strictObject({ ...attemptBase, state: z.literal('running') }),
  z.strictObject({ ...attemptBase, state: z.literal('ready'), candidate: sidebarCandidateSchema }),
  z.strictObject({ ...attemptBase, state: z.literal('applied') }),
  z.strictObject({ ...attemptBase, state: z.literal('adopted') }),
  z.strictObject({ ...attemptBase, state: z.literal('discarded'), reason: reasonSchema.optional() }),
  z.strictObject({ ...attemptBase, state: z.literal('failed'), reason: reasonSchema.optional() }),
  z.strictObject({ ...attemptBase, state: z.literal('skipped'), reason: reasonSchema.optional() }),
  z.strictObject({ ...attemptBase, state: z.literal('stale'), reason: reasonSchema.optional() }),
  z.strictObject({ ...attemptBase, state: z.literal('superseded'), reason: reasonSchema.optional() }),
])

export type SidebarRecord = z.infer<typeof sidebarRecordSchema>

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    [RESHAPE_SIDEBAR_RECORD]: SidebarRecord
  }
}

export const SIDEBAR_ACTIVITY_STATES = [
  'running', 'ready', 'applied', 'adopted', 'discarded', 'failed', 'skipped', 'stale', 'superseded',
] as const
export type SidebarActivityState = (typeof SIDEBAR_ACTIVITY_STATES)[number]

/** The browser-safe activity row. No raw provider output, errors or reasoning. */
export interface SidebarActivity {
  readonly id: string
  readonly mode: 'auto' | 'manual'
  readonly turn: number | null
  readonly state: SidebarActivityState
  readonly reason?: string
  readonly elapsedMs?: number
  readonly startedAtMs?: number
  readonly provider?: string
  readonly model?: string
  readonly shadowedNodes?: number
  readonly summaryChars?: number
  readonly surfaceTokensBefore?: number
  readonly surfaceTokensAfter?: number
}

/** A manual candidate displayed for review. Adopting commits this exact draft. */
export interface SidebarPending {
  readonly attemptId: string
  readonly turn: number
  readonly provider: string
  readonly model: string
  readonly summaryText: string
  readonly summaryChars: number
  readonly shadowedNodes: number
  readonly shadowedTokens: number
  readonly framedSummaryTokens: number
  readonly elapsedMs: number
  readonly createdAtSeq: number
}

export interface ReshapeSidebarView {
  readonly version: 1
  readonly activities: readonly SidebarActivity[]
  readonly pending: SidebarPending | null
}

/** Internal projection state; the framed message payload is never sent to the browser. */
export interface ReshapeSidebarState {
  readonly version: 1
  readonly activities: readonly SidebarActivity[]
  readonly pending: (SidebarPending & { readonly candidate: SidebarCandidate }) | null
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    reshapeContextSidebar: SessionProjectionSummaryExcluded<ReshapeSidebarView>
  }
}

const activitySchema = z.object({
  id: z.string(),
  mode: z.enum(['auto', 'manual']),
  turn: z.number().int().nonnegative().nullable(),
  state: z.enum(SIDEBAR_ACTIVITY_STATES),
  reason: reasonSchema.optional(),
  elapsedMs: countSchema.optional(),
  startedAtMs: countSchema.optional(),
  provider: boundedText.optional(),
  model: boundedText.optional(),
  shadowedNodes: countSchema.optional(),
  summaryChars: countSchema.optional(),
  surfaceTokensBefore: countSchema.optional(),
  surfaceTokensAfter: countSchema.optional(),
})

const pendingBase = {
  attemptId: z.string(),
  turn: z.number().int().nonnegative(),
  provider: boundedText,
  model: boundedText,
  summaryText: z.string().max(SIDEBAR_CANDIDATE_CHAR_LIMIT),
  summaryChars: countSchema,
  shadowedNodes: countSchema,
  shadowedTokens: countSchema,
  framedSummaryTokens: countSchema,
  elapsedMs: countSchema,
  createdAtSeq: countSchema,
}

export const sidebarViewSchema = z.object({
  version: z.literal(1),
  activities: z.array(activitySchema),
  pending: z.strictObject(pendingBase).nullable(),
})

export const sidebarStateSchema = z.object({
  version: z.literal(1),
  activities: z.array(activitySchema),
  pending: z.strictObject({ ...pendingBase, candidate: sidebarCandidateSchema }).nullable(),
})

export function initialSidebarState(): ReshapeSidebarState {
  return { version: 1, activities: [], pending: null }
}

/** Append one validated, ignorable sidebar record outside the model-visible surface. */
export function appendSidebarRecord(session: { id: unknown }, record: SidebarRecord): void {
  const parsed = sidebarRecordSchema.parse(record)
  if (parsed.state === 'ready') {
    if (JSON.stringify(parsed.candidate).length > SIDEBAR_CANDIDATE_CHAR_LIMIT) {
      throw new Error('reshape sidebar: candidate exceeds the review payload bound')
    }
  }
  appendPluginRecord(session as never, RESHAPE_SIDEBAR_RECORD, parsed)
}

export function sidebarSummaryText(summary: readonly unknown[]): string {
  return summary
    .filter((block): block is { type: 'text'; text: string } => (
      typeof block === 'object' && block !== null
      && (block as { type?: unknown }).type === 'text'
      && typeof (block as { text?: unknown }).text === 'string'
    ))
    .map(block => block.text)
    .join('')
}

function activityFromRecord(record: SidebarRecord): SidebarActivity {
  const base: { -readonly [K in keyof SidebarActivity]: SidebarActivity[K] } = {
    id: record.attemptId,
    mode: record.mode,
    turn: record.turn,
    state: record.state,
  }
  if ('reason' in record && record.reason !== undefined) base.reason = record.reason
  if (record.elapsedMs !== undefined) base.elapsedMs = record.elapsedMs
  if (record.startedAtMs !== undefined) base.startedAtMs = record.startedAtMs
  if (record.provider !== undefined) base.provider = record.provider
  if (record.model !== undefined) base.model = record.model
  if (record.shadowedNodes !== undefined) base.shadowedNodes = record.shadowedNodes
  if (record.summaryChars !== undefined) base.summaryChars = record.summaryChars
  if (record.surfaceTokensBefore !== undefined) base.surfaceTokensBefore = record.surfaceTokensBefore
  if (record.surfaceTokensAfter !== undefined) base.surfaceTokensAfter = record.surfaceTokensAfter
  if (record.state === 'ready') base.summaryChars = sidebarSummaryText(record.candidate.summary as readonly unknown[]).length
  return base
}

function replaceActivity(
  activities: readonly SidebarActivity[],
  activity: SidebarActivity,
): readonly SidebarActivity[] {
  return [activity, ...activities.filter(item => item.id !== activity.id)]
    .slice(0, SIDEBAR_HISTORY_LIMIT)
}

/**
 * Mark the outstanding draft stale and its activity row with it. Used for a
 * later turn, a new auto attempt or a compaction not initiated by Adopt.
 */
function retirePending(
  state: ReshapeSidebarState,
  reason: string,
): ReshapeSidebarState {
  const pending = state.pending
  if (pending === null) return state
  const activities = state.activities.map((item): SidebarActivity => (
    item.id === pending.attemptId && item.state === 'ready'
      ? { ...item, state: 'stale', reason }
      : item
  ))
  return { ...state, activities, pending: null }
}

/** Pure fold for the sidebar projection. Unknown/malformed plugin records are ignored. */
export function applySidebarEvent(state: ReshapeSidebarState, event: SessionEvent): ReshapeSidebarState {
  const type = String(event.type)
  // These records never reach the surface. A new turn or compaction after a
  // draft makes its old range non-adoptable without guessing from timing.
  if (type === 'turn/start' || type === 'compaction/start') {
    if (state.pending !== null && event.seq > state.pending.createdAtSeq) {
      return retirePending(state, type === 'turn/start' ? 'new_turn' : 'context_changed')
    }
    return state
  }

  const pluginRecord = pluginRecordOf(event)
  if (pluginRecord === undefined || pluginRecord.type !== RESHAPE_SIDEBAR_RECORD) return state
  const parsed = sidebarRecordSchema.safeParse(pluginRecord.data)
  if (!parsed.success) return state
  const record = parsed.data

  let activities = state.activities
  let pending = state.pending
  if (record.state === 'running') {
    // Retry starts a new attempt before its replacement is ready. Older drafts
    // remain in history as superseded, never as an actionable second draft.
    activities = activities.map((item): SidebarActivity => (
      item.state === 'ready'
        ? { ...item, state: 'superseded', reason: record.mode === 'manual' ? 'retry' : 'context_changed' }
        : item
    ))
    pending = null
  } else if (record.state === 'ready') {
    const candidate = record.candidate
    pending = {
      attemptId: record.attemptId,
      turn: record.turn ?? 0,
      provider: candidate.provider,
      model: candidate.model,
      summaryText: sidebarSummaryText(candidate.summary as readonly unknown[]),
      summaryChars: sidebarSummaryText(candidate.summary as readonly unknown[]).length,
      shadowedNodes: candidate.shadowedSeqs.length,
      shadowedTokens: candidate.shadowedTokenCount,
      framedSummaryTokens: candidate.framedSummaryTokenCount,
      elapsedMs: record.elapsedMs ?? 0,
      createdAtSeq: Number(event.seq),
      candidate,
    }
  } else if (pending !== null && pending.attemptId === record.attemptId) {
    pending = null
  }
  activities = replaceActivity(activities, activityFromRecord(record))
  return { ...state, activities, pending }
}

/** Derive the same review state directly from committed events for a command handler. */
export function deriveSidebarState(events: readonly SessionEvent[]): ReshapeSidebarState {
  let state = initialSidebarState()
  for (const event of events) state = applySidebarEvent(state, event)
  return state
}

export function sidebarWireView(state: ReshapeSidebarState): ReshapeSidebarView {
  if (state.pending === null) {
    return state.version === 1 && state.activities.length === 0
      ? EMPTY_SIDEBAR_VIEW
      : { version: 1, activities: state.activities, pending: null }
  }
  const { candidate: _candidate, ...pending } = state.pending
  return { version: 1, activities: state.activities, pending }
}

const EMPTY_SIDEBAR_VIEW: ReshapeSidebarView = Object.freeze({ version: 1, activities: [], pending: null })

export const reshapeSidebarProjection = {
  key: RESHAPE_SIDEBAR_PROJECTION,
  stateSchema: sidebarStateSchema as unknown as z.ZodType<ReshapeSidebarState>,
  init(_header: SessionHeader, _inheritedEventCount: unknown): ReshapeSidebarState {
    return initialSidebarState()
  },
  apply: applySidebarEvent,
  stateVersion: SIDEBAR_STATE_VERSION,
  wire: {
    viewSchema: sidebarViewSchema as unknown as z.ZodType<ReshapeSidebarView>,
    view: sidebarWireView,
    summary: false as const,
  },
}
