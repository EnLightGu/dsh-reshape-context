/**
 * On-demand, read-only comparison of one conversation's model-visible context.
 *
 * This is a separate projection from the inspector. The inspector stays at
 * stateVersion 3 and keeps only its latest comparison. This unit additionally
 * retains the complete current surface, complete before/after surfaces for the
 * latest few committed compressions, and bounded numeric attempt timing.
 *
 * It is deliberately excluded from session summary/list payloads. The settings
 * page requests it only for the one conversation the user is inspecting.
 */

import { z } from 'zod'
import { deriveEventMessage, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'

import {
  applyInspectorEvent,
  initialInspectorState,
  inspectorStateSchema,
  type InspectorAttempt,
  type InspectorNode,
  type InspectorNodeCategory,
  type InspectorAttemptTrigger,
  type ReshapeContextInspectorView,
} from './inspector.ts'
import { RESHAPE_SIDEBAR_RECORD, sidebarRecordSchema } from './sidebar.ts'

export const RESHAPE_COMPARE_PROJECTION = 'reshapeContextCompare' as const
export const COMPARE_STATE_VERSION = 1

/** Detail is bounded; total counters still report everything observed. */
export const COMPARE_ATTEMPT_HISTORY_LIMIT = 128
export const COMPARE_ACTIVITY_HISTORY_LIMIT = 128
export const COMPARE_COMPACTION_HISTORY_LIMIT = 64
export const COMPARE_FULL_SNAPSHOT_LIMIT = 4

export interface CompareNode extends InspectorNode {
  /** Fixed-heuristic `estimateMessage` price, including hidden reasoning. */
  readonly estimatedTokens: number
}

export interface CompareCategoryMetrics {
  readonly nodes: number
  readonly tokens: number
  readonly chars: number
}

export interface CompareMetrics {
  readonly nodes: number
  readonly tokens: number
  readonly chars: number
  readonly hiddenReasoningChars: number
  readonly truncatedNodes: number
  readonly byCategory: Readonly<Record<InspectorNodeCategory, CompareCategoryMetrics>>
}

export interface CompareCompaction {
  readonly id: number
  readonly attemptId: number | null
  /** Matching sidebar generation activity, when this commit came through Reshape. */
  readonly activityId: string | null
  readonly trigger: InspectorAttemptTrigger
  readonly compactionId: string
  readonly summarySeq: number
  readonly replacementSeq: number
  readonly provider: string
  readonly model: string
  /** Fixed-heuristic price committed on compaction/summary for the replaced span. */
  readonly shadowedTokens: number
  /** Number of surface nodes in the exact replaced span. */
  readonly shadowedNodes: number
  readonly summaryChars: number | null
  /** Entire context immediately before this commit. Null once detail is aged out. */
  readonly before: readonly CompareNode[] | null
  /** Entire context immediately after this commit. Null once detail is aged out. */
  readonly after: readonly CompareNode[] | null
  readonly beforeMetrics: CompareMetrics
  readonly afterMetrics: CompareMetrics
}

export interface CompareAttempt extends InspectorAttempt {
  /** Stable ordinal within this projection's retained history. */
  readonly id: number
}

export type CompareActivityState =
  | 'running' | 'ready' | 'applied' | 'adopted' | 'discarded'
  | 'failed' | 'skipped' | 'stale' | 'superseded'

/**
 * Actual summarization/candidate attempt timing recorded by Reshape itself.
 * Unlike compaction lifecycle timing, this also covers manual candidates that
 * were retried, discarded, or never adopted. Candidate text/raw output is not
 * copied into this compact view.
 */
export interface CompareActivity {
  readonly id: string
  readonly mode: 'auto' | 'manual'
  readonly turn: number | null
  readonly state: CompareActivityState
  readonly reason: string | null
  readonly elapsedMs: number | null
  readonly startedAtMs: number | null
  readonly provider: string | null
  readonly model: string | null
  readonly shadowedNodes: number | null
  readonly summaryChars: number | null
  readonly surfaceTokensBefore: number | null
  readonly surfaceTokensAfter: number | null
}

export interface ReshapeContextCompareView {
  readonly version: 1
  /** Every active model-visible surface node, in surface order. */
  readonly surface: readonly CompareNode[]
  readonly metrics: CompareMetrics
  readonly compactions: readonly CompareCompaction[]
  readonly attempts: readonly CompareAttempt[]
  readonly activities: readonly CompareActivity[]
  readonly totalCompactions: number
  readonly totalAttempts: number
  readonly totalActivities: number
  readonly omittedCompactions: number
  readonly omittedAttempts: number
  readonly omittedActivities: number
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    reshapeContextCompare: SessionProjectionSummaryExcluded<ReshapeContextCompareView>
  }
}

export interface CompareState {
  readonly version: 1
  readonly inspector: ReshapeContextInspectorView
  /** Current surface only; compaction snapshots carry their own price. */
  readonly nodeTokens: Readonly<Record<string, number>>
  readonly compactions: readonly CompareCompaction[]
  readonly attempts: readonly CompareAttempt[]
  readonly activities: readonly CompareActivity[]
  readonly totalAttempts: number
  readonly totalActivities: number
  readonly currentAttemptId: number | null
}

const CATEGORIES: readonly InspectorNodeCategory[] = [
  'system', 'user', 'assistant', 'tool', 'context', 'checkpoint', 'other',
]

const categoryMetricsSchema = z.object({
  nodes: z.number().int().nonnegative(),
  tokens: z.number().nonnegative(),
  chars: z.number().int().nonnegative(),
})

const metricsSchema = z.object({
  nodes: z.number().int().nonnegative(),
  tokens: z.number().nonnegative(),
  chars: z.number().int().nonnegative(),
  hiddenReasoningChars: z.number().int().nonnegative(),
  truncatedNodes: z.number().int().nonnegative(),
  byCategory: z.object({
    system: categoryMetricsSchema,
    user: categoryMetricsSchema,
    assistant: categoryMetricsSchema,
    tool: categoryMetricsSchema,
    context: categoryMetricsSchema,
    checkpoint: categoryMetricsSchema,
    other: categoryMetricsSchema,
  }),
})

const compareNodeSchema = z.object({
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
  estimatedTokens: z.number().nonnegative(),
})

const compactionSchema = z.object({
  id: z.number().int().positive(),
  attemptId: z.number().int().positive().nullable(),
  activityId: z.string().min(1).max(96).nullable(),
  trigger: z.union([z.literal('automatic'), z.literal('manual'), z.literal('unknown')]),
  compactionId: z.string(),
  summarySeq: z.number().int().nonnegative(),
  replacementSeq: z.number().int().nonnegative(),
  provider: z.string(),
  model: z.string(),
  shadowedTokens: z.number().nonnegative(),
  shadowedNodes: z.number().int().nonnegative(),
  summaryChars: z.number().int().nonnegative().nullable(),
  before: z.array(compareNodeSchema).nullable(),
  after: z.array(compareNodeSchema).nullable(),
  beforeMetrics: metricsSchema,
  afterMetrics: metricsSchema,
})

const attemptUsageSchema = z.object({
  inputTokens: z.number().nonnegative().nullable(),
  outputTokens: z.number().nonnegative().nullable(),
  totalTokens: z.number().nonnegative().nullable(),
  cacheReadTokens: z.number().nonnegative().nullable(),
})

const attemptSchema = z.object({
  id: z.number().int().positive(),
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
    z.literal('changed'), z.literal('busy'), z.literal('failed'), z.literal('interrupted'),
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

const activityStateSchema = z.union([
  z.literal('running'), z.literal('ready'), z.literal('applied'), z.literal('adopted'),
  z.literal('discarded'), z.literal('failed'), z.literal('skipped'), z.literal('stale'),
  z.literal('superseded'),
])

const activitySchema = z.object({
  id: z.string().min(1).max(96),
  mode: z.union([z.literal('auto'), z.literal('manual')]),
  turn: z.number().int().nonnegative().nullable(),
  state: activityStateSchema,
  reason: z.string().max(60).nullable(),
  elapsedMs: z.number().nonnegative().nullable(),
  startedAtMs: z.number().nonnegative().nullable(),
  provider: z.string().max(256).nullable(),
  model: z.string().max(256).nullable(),
  shadowedNodes: z.number().int().nonnegative().nullable(),
  summaryChars: z.number().int().nonnegative().nullable(),
  surfaceTokensBefore: z.number().nonnegative().nullable(),
  surfaceTokensAfter: z.number().nonnegative().nullable(),
})

export const compareStateSchema = z.object({
  version: z.literal(1),
  inspector: inspectorStateSchema,
  nodeTokens: z.record(z.string(), z.number().nonnegative()),
  compactions: z.array(compactionSchema),
  attempts: z.array(attemptSchema),
  activities: z.array(activitySchema),
  totalAttempts: z.number().int().nonnegative(),
  totalActivities: z.number().int().nonnegative(),
  currentAttemptId: z.number().int().positive().nullable(),
})

export const compareViewSchema = z.object({
  version: z.literal(1),
  surface: z.array(compareNodeSchema),
  metrics: metricsSchema,
  compactions: z.array(compactionSchema),
  attempts: z.array(attemptSchema),
  activities: z.array(activitySchema),
  totalCompactions: z.number().int().nonnegative(),
  totalAttempts: z.number().int().nonnegative(),
  totalActivities: z.number().int().nonnegative(),
  omittedCompactions: z.number().int().nonnegative(),
  omittedAttempts: z.number().int().nonnegative(),
  omittedActivities: z.number().int().nonnegative(),
})

interface MutableCategoryMetrics {
  nodes: number
  tokens: number
  chars: number
}

function emptyCategoryMetrics(): Record<InspectorNodeCategory, MutableCategoryMetrics> {
  return {
    system: { nodes: 0, tokens: 0, chars: 0 },
    user: { nodes: 0, tokens: 0, chars: 0 },
    assistant: { nodes: 0, tokens: 0, chars: 0 },
    tool: { nodes: 0, tokens: 0, chars: 0 },
    context: { nodes: 0, tokens: 0, chars: 0 },
    checkpoint: { nodes: 0, tokens: 0, chars: 0 },
    other: { nodes: 0, tokens: 0, chars: 0 },
  }
}

/** Deterministic presentation aggregates; no text is copied into metrics. */
export function metricsOfNodes(nodes: readonly CompareNode[]): CompareMetrics {
  const byCategory = emptyCategoryMetrics()
  let tokens = 0
  let chars = 0
  let hiddenReasoningChars = 0
  let truncatedNodes = 0
  for (const node of nodes) {
    const category = CATEGORIES.includes(node.category) ? node.category : 'other'
    const price = Number.isFinite(node.estimatedTokens) && node.estimatedTokens > 0 ? node.estimatedTokens : 0
    const nodeChars = Number.isFinite(node.chars) && node.chars > 0 ? node.chars : 0
    byCategory[category].nodes += 1
    byCategory[category].tokens += price
    byCategory[category].chars += nodeChars
    tokens += price
    chars += nodeChars
    hiddenReasoningChars += Number.isFinite(node.hiddenReasoningChars) && node.hiddenReasoningChars > 0
      ? node.hiddenReasoningChars : 0
    if (node.truncated) truncatedNodes += 1
  }
  return {
    nodes: nodes.length,
    tokens,
    chars,
    hiddenReasoningChars,
    truncatedNodes,
    byCategory,
  }
}

export function initialCompareState(): CompareState {
  return {
    version: 1,
    inspector: initialInspectorState(),
    nodeTokens: {},
    compactions: [],
    attempts: [],
    activities: [],
    totalAttempts: 0,
    totalActivities: 0,
    currentAttemptId: null,
  }
}

function nodesWithTokens(
  nodes: readonly InspectorNode[],
  tokens: Readonly<Record<string, number>>,
): CompareNode[] {
  return nodes.map(node => ({
    ...node,
    estimatedTokens: tokens[String(node.seq)] ?? 0,
  }))
}

function eventTokens(event: SessionEvent): number {
  try {
    const message = deriveEventMessage(event)
    return message === null ? 0 : Math.max(0, estimateMessage(message))
  } catch {
    // Malformed records belong to the host's log validator. This display fold
    // must not turn an unrelated invalid record into a failed projection.
    return 0
  }
}

function sameNumbers(left: Readonly<Record<string, number>>, right: Readonly<Record<string, number>>): boolean {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return leftKeys.length === rightKeys.length && leftKeys.every(key => left[key] === right[key])
}

function syncNodeTokens(
  state: CompareState,
  nextInspector: ReshapeContextInspectorView,
  event: SessionEvent,
): Readonly<Record<string, number>> {
  const hasNewNode = nextInspector.surface.some(node => state.nodeTokens[String(node.seq)] === undefined)
  if (!hasNewNode) return state.nodeTokens
  const next: Record<string, number> = {}
  let price: number | undefined
  for (const node of nextInspector.surface) {
    const key = String(node.seq)
    const known = state.nodeTokens[key]
    if (known !== undefined) next[key] = known
    else {
      if (price === undefined) price = eventTokens(event)
      next[key] = price
    }
  }
  return sameNumbers(state.nodeTokens, next) ? state.nodeTokens : next
}

function trimmedAttempts(attempts: CompareAttempt[]): CompareAttempt[] {
  return attempts.length > COMPARE_ATTEMPT_HISTORY_LIMIT
    ? attempts.slice(-COMPARE_ATTEMPT_HISTORY_LIMIT)
    : attempts
}

function copyAttempt(id: number, attempt: InspectorAttempt): CompareAttempt {
  return { id, ...attempt }
}

interface AttemptUpdate {
  readonly attempts: readonly CompareAttempt[]
  readonly totalAttempts: number
  readonly currentAttemptId: number | null
}

function syncAttempts(state: CompareState, nextInspector: ReshapeContextInspectorView, event: SessionEvent): AttemptUpdate {
  const previous = state.inspector.lastAttempt
  const current = nextInspector.lastAttempt
  if (current === previous) {
    return {
      attempts: state.attempts,
      totalAttempts: state.totalAttempts,
      currentAttemptId: state.currentAttemptId,
    }
  }

  let attempts = [...state.attempts]
  let total = state.totalAttempts
  let currentId = state.currentAttemptId
  const previousId = currentId
  const replaceCurrent = (record: CompareAttempt): void => {
    const index = attempts.findIndex(entry => entry.id === record.id)
    if (index >= 0) attempts[index] = record
  }

  // The inspector's start branch replaces lastAttempt without an intermediate
  // interrupted object. Keep the previous running record honest in our history.
  if (event.type === 'compaction/start' && previousId !== null && previous?.status === 'running') {
    const old = attempts.find(entry => entry.id === previousId)
    if (old !== undefined) {
      replaceCurrent({
        ...old,
        status: 'interrupted',
        reason: 'interrupted',
        finishedSeq: null,
        elapsedMs: null,
      })
    }
  }

  if (current === null || current === undefined) {
    return { attempts: trimmedAttempts(attempts), totalAttempts: total, currentAttemptId: currentId }
  }

  if (event.type === 'compaction/start' || previousId === null || previous?.status !== 'running') {
    total += 1
    currentId = total
    attempts.push(copyAttempt(total, current))
  } else {
    const currentRecord = attempts.find(entry => entry.id === currentId)
    if (currentRecord !== undefined) {
      replaceCurrent({ ...currentRecord, ...current })
    } else {
      currentId = currentId ?? ++total
      attempts.push(copyAttempt(currentId, current))
    }
  }
  return { attempts: trimmedAttempts(attempts), totalAttempts: total, currentAttemptId: currentId }
}

function trimCompactionDetails(records: CompareCompaction[]): CompareCompaction[] {
  let fullRemaining = COMPARE_FULL_SNAPSHOT_LIMIT
  const result = [...records]
  for (let index = result.length - 1; index >= 0; index -= 1) {
    const record = result[index]
    if (record === undefined) continue
    const detailed = record.before !== null && record.after !== null
    if (detailed && fullRemaining > 0) {
      fullRemaining -= 1
    } else if (record.before !== null || record.after !== null) {
      result[index] = { ...record, before: null, after: null }
    }
  }
  return result
}

function trimmedActivities(activities: CompareActivity[]): CompareActivity[] {
  return activities.length > COMPARE_ACTIVITY_HISTORY_LIMIT
    ? activities.slice(-COMPARE_ACTIVITY_HISTORY_LIMIT)
    : activities
}

function optionalNumber(value: number | undefined, fallback: number | null): number | null {
  return value === undefined ? fallback : value
}

function optionalText(value: string | undefined, fallback: string | null): string | null {
  return value === undefined ? fallback : value
}

interface ActivityUpdate {
  readonly activities: readonly CompareActivity[]
  readonly totalActivities: number
}

/**
 * Keep a compact, actual generation-attempt history from the plugin's own
 * ignorable sidebar records. The candidate summary text never enters this
 * state. Records update one row per attempt id, so ready → adopted/discarded/
 * superseded etc. does not double count an attempt.
 */
function syncActivities(state: CompareState, event: SessionEvent): ActivityUpdate {
  const unchanged: ActivityUpdate = { activities: state.activities, totalActivities: state.totalActivities }
  let base = state.activities
  if ((event.type === 'turn/start' || event.type === 'compaction/start')
    && base.some(entry => entry.state === 'ready')) {
    const reason = event.type === 'turn/start' ? 'new_turn' : 'context_changed'
    base = base.map(entry => entry.state === 'ready'
      ? { ...entry, state: 'stale', reason } : entry)
  }
  if (String(event.type) !== RESHAPE_SIDEBAR_RECORD) {
    return base === state.activities ? unchanged : { activities: base, totalActivities: state.totalActivities }
  }
  const pluginRecord = pluginRecordOf(event)
  if (pluginRecord === undefined || pluginRecord.type !== RESHAPE_SIDEBAR_RECORD) {
    return base === state.activities ? unchanged : { activities: base, totalActivities: state.totalActivities }
  }
  const parsed = sidebarRecordSchema.safeParse(pluginRecord.data)
  if (!parsed.success) {
    return base === state.activities ? unchanged : { activities: base, totalActivities: state.totalActivities }
  }
  const record = parsed.data
  if (record.state === 'running' && base.some(entry => entry.state === 'ready')) {
    base = base.map(entry => entry.state === 'ready'
      ? { ...entry, state: 'superseded', reason: record.mode === 'manual' ? 'retry' : 'context_changed' }
      : entry)
  }
  const prior = base.find(entry => entry.id === record.attemptId)
  const next: CompareActivity = {
    id: record.attemptId,
    mode: record.mode,
    turn: record.turn,
    state: record.state,
    reason: 'reason' in record && record.reason !== undefined ? record.reason : null,
    elapsedMs: optionalNumber(record.elapsedMs, prior?.elapsedMs ?? null),
    startedAtMs: optionalNumber(record.startedAtMs, prior?.startedAtMs ?? null),
    provider: optionalText(record.provider, prior?.provider ?? null),
    model: optionalText(record.model, prior?.model ?? null),
    shadowedNodes: optionalNumber(record.shadowedNodes, prior?.shadowedNodes ?? null),
    summaryChars: optionalNumber(record.summaryChars, prior?.summaryChars ?? null),
    surfaceTokensBefore: optionalNumber(record.surfaceTokensBefore, prior?.surfaceTokensBefore ?? null),
    surfaceTokensAfter: optionalNumber(record.surfaceTokensAfter, prior?.surfaceTokensAfter ?? null),
  }
  let activities: CompareActivity[]
  if (prior === undefined) {
    activities = trimmedActivities([...base, next])
  } else {
    activities = base.map(entry => entry.id === next.id ? next : entry)
  }
  return {
    activities,
    totalActivities: prior === undefined ? state.totalActivities + 1 : state.totalActivities,
  }
}

function activityMatchesCompaction(compaction: CompareCompaction, activity: CompareActivity): boolean {
  if (compaction.trigger === 'automatic') {
    return activity.mode === 'auto'
      && activity.state === 'applied'
      && activity.surfaceTokensBefore === compaction.beforeMetrics.tokens
      && activity.surfaceTokensAfter === compaction.afterMetrics.tokens
      && (compaction.summaryChars === null || activity.summaryChars === null
        || activity.summaryChars === compaction.summaryChars)
  }
  if (compaction.trigger === 'manual') {
    return activity.mode === 'manual'
      && activity.state === 'adopted'
      && (activity.provider === null || activity.provider === compaction.provider)
      && (activity.model === null || activity.model === compaction.model)
      && (activity.shadowedNodes === null || activity.shadowedNodes === compaction.shadowedNodes)
      && (compaction.summaryChars === null || activity.summaryChars === null
        || activity.summaryChars === compaction.summaryChars)
  }
  return false
}

/**
 * Attach one actual generation activity to each successful Reshape commit.
 * Commits without a matching plugin activity (for example a direct /compact)
 * keep their lifecycle elapsed time as the only timing source.
 */
export function correlateCompactionActivities(
  compactions: readonly CompareCompaction[],
  activities: readonly CompareActivity[],
): CompareCompaction[] {
  const used = new Set<string>()
  return compactions.map(compaction => {
    const matched = activities.find(activity => (
      !used.has(activity.id) && activityMatchesCompaction(compaction, activity)
    ))
    if (matched !== undefined) used.add(matched.id)
    return { ...compaction, activityId: matched?.id ?? null }
  })
}

/**
 * Pure projection fold. Unrelated events return the exact same state object,
 * preserving the session-projection registry's publication/cache semantics.
 */
export function applyCompareEvent(state: CompareState, event: SessionEvent): CompareState {
  const nextInspector = applyInspectorEvent(state.inspector, event)
  const activityUpdate = syncActivities(state, event)
  if (nextInspector === state.inspector && activityUpdate.activities === state.activities) return state

  const nodeTokens = syncNodeTokens(state, nextInspector, event)
  const attemptUpdate = syncAttempts(state, nextInspector, event)
  let compactions = state.compactions
  const nextLast = nextInspector.lastCompaction
  if (nextLast !== null && nextLast !== state.inspector.lastCompaction) {
    const before = nodesWithTokens(state.inspector.surface, state.nodeTokens)
    const after = nodesWithTokens(nextInspector.surface, nodeTokens)
    const matching = attemptUpdate.attempts.find(entry => entry.compactionId === nextLast.compactionId)
    const record: CompareCompaction = {
      id: nextInspector.totalCompactions,
      attemptId: matching?.id ?? attemptUpdate.currentAttemptId,
      activityId: null,
      trigger: matching?.trigger ?? 'unknown',
      compactionId: nextLast.compactionId,
      summarySeq: nextLast.summarySeq,
      replacementSeq: nextLast.replacementSeq,
      provider: nextLast.provider,
      model: nextLast.model,
      shadowedTokens: nextLast.shadowedTokens,
      shadowedNodes: nextLast.before.length,
      summaryChars: matching?.summaryChars ?? null,
      before,
      after,
      beforeMetrics: metricsOfNodes(before),
      afterMetrics: metricsOfNodes(after),
    }
    compactions = trimCompactionDetails([
      ...state.compactions,
      record,
    ].slice(-COMPARE_COMPACTION_HISTORY_LIMIT))
  }

  return {
    version: 1,
    inspector: nextInspector,
    nodeTokens,
    compactions,
    attempts: attemptUpdate.attempts,
    activities: activityUpdate.activities,
    totalAttempts: attemptUpdate.totalAttempts,
    totalActivities: activityUpdate.totalActivities,
    currentAttemptId: attemptUpdate.currentAttemptId,
  }
}

export function compareView(state: CompareState): ReshapeContextCompareView {
  const surface = nodesWithTokens(state.inspector.surface, state.nodeTokens)
  const compactions = correlateCompactionActivities(state.compactions, state.activities)
  return {
    version: 1,
    surface,
    metrics: metricsOfNodes(surface),
    compactions,
    attempts: state.attempts,
    activities: state.activities,
    totalCompactions: state.inspector.totalCompactions,
    totalAttempts: state.totalAttempts,
    totalActivities: state.totalActivities,
    omittedCompactions: Math.max(0, state.inspector.totalCompactions - state.compactions.length),
    omittedAttempts: Math.max(0, state.totalAttempts - state.attempts.length),
    omittedActivities: Math.max(0, state.totalActivities - state.activities.length),
  }
}

export const reshapeContextCompareProjection = {
  key: RESHAPE_COMPARE_PROJECTION,
  stateSchema: compareStateSchema as unknown as z.ZodType<CompareState>,
  init(_header: SessionHeader, _inheritedEventCount: unknown) {
    return initialCompareState()
  },
  apply: applyCompareEvent,
  stateVersion: COMPARE_STATE_VERSION,
  wire: {
    viewSchema: compareViewSchema as unknown as z.ZodType<ReshapeContextCompareView>,
    view: compareView,
    summary: false as const,
  },
}
