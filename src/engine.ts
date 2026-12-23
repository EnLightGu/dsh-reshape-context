/**
 * Per-turn checkpoint compaction service for DeepSeek Harness.
 *
 * The engine deliberately keeps DSH's durable replay / surface transaction
 * provider. What is different is the scope of a transaction: every automatic
 * attempt selects only the current turn's surface suffix and every previous
 * checkpoint stays in the visible surface.
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {
  Agent,
} from '@deepseek-ai/dsh-agent'
import type { CommandId } from '@deepseek-ai/dsh-commands/types'
import type {} from '@deepseek-ai/dsh-commands'
import {
  ManualCompactionError,
} from '@deepseek-ai/dsh-compaction'
import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'

import { costRecorder, type UsageObserver } from './reply-cost.ts'
import { createDeadline, type Deadline } from './abort.ts'
import { Config, readConfigValue, resolveConfig } from './config.ts'
import type { ReshapeContextConfig, ResolvedReshapeContextConfig } from './config.ts'
import {
  RESHAPE_CONTROL_SERVICE,
  snapshotFromConfig,
  type ReshapeContextControlView,
} from './control.ts'
import {
  classifyFailure,
  describeError,
  logAttempt,
  traceDiagnostic,
  type AttemptRecord,
} from './diagnostics.ts'
import {
  reshapeContextCompareProjection,
} from './context-compare.ts'
import { reshapeInspectorProjection } from './inspector.ts'
import { isReplySummaryTooShort } from './reply-checkpoint.ts'
import { createRecallTool } from './recall.ts'
import {
  appendSidebarRecord,
  deriveSidebarState,
  reshapeSidebarProjection,
  sidebarSummaryText,
  type SidebarCandidate,
  type SidebarRecord,
} from './sidebar.ts'
import {
  checkTurnRange,
  isCompactedCheckpointRange,
  hasLargeToolEvidence,
  selectCurrentReplyRange,
  selectLatestReplyRange,
  type TurnRange,
} from './selection.ts'
import {
  assertNoActiveCompaction,
  commitPreviewSurfaceRegion,
  compactSurfaceRegion,
  previewSurfaceRegion,
  type PreviewCompactionResult,
} from './vendor/dsh-compaction-basic/region.ts'
import type {
  SummarizationInput,
  SummaryResult,
} from './vendor/dsh-compaction-basic/summarizer.ts'
import {
  createSummaryStagingBudget,
  createReplySummaryOutcome,
  type SummaryObservation,
} from './summarize.ts'
import type { SummaryBudgetPlan } from './summary-policy.ts'
import { rememberReplySummary, rewriteSubagentSettledMessage } from './subagent-reply.ts'

type RegionDependencies = Parameters<typeof compactSurfaceRegion>[0]

/** Flatten the chosen plan into the existing attempt record. */
function budgetTrace(budget: SummaryBudgetPlan): Partial<AttemptRecord> {
  return {
    summaryBudgetMode: budget.budgetMode,
    compressionLevel: budget.compressionLevel,
    sourceTokensEstimated: budget.sourceTokens,
    summaryTargetTokens: budget.targetTokens,
    summaryEffectiveMaxTokens: budget.effectiveMaxOutputTokens,
    summaryConfiguredMaxTokens: budget.configuredMaxOutputTokens,
  }
}

function observationTrace(observation: SummaryObservation): Record<string, unknown> {
  return {
    strategy: observation.strategy,
    attempts: observation.attempts,
    initialIssues: observation.initialIssues,
    finalIssues: observation.finalIssues,
    rawOutputChars: observation.rawOutputChars,
    ...(observation.budget === undefined ? {} : budgetTrace(observation.budget)),
    ...(observation.precompaction === undefined ? {} : { precompaction: observation.precompaction }),
  }
}

interface AttemptOutcome {
  readonly result: CompactionResult
  readonly belowThreshold?: boolean
  readonly totalTokensAfter?: number
}

/** A read-only candidate returned to the preview command and the UI. */
export interface ReshapePreview {
  readonly kind: 'previewed'
  readonly startSeq: number
  readonly endSeq: number
  readonly turn: number
  readonly shadowedNodes: number
  readonly shadowedTokens: number
  readonly framedSummaryTokens: number
  readonly elapsedMs: number
  readonly provider: string
  readonly model: string
  /** The exact framed checkpoint message that an explicit apply would append. */
  readonly checkpointText: string
  /** The model's validated summary without the outer checkpoint framing. */
  readonly summaryText: string
}

export type ReshapePreviewOutcome =
  | ReshapePreview
  | { readonly kind: 'skipped'; readonly reason: string }

const PREVIEW_SKIP_TEXT: Readonly<Record<string, string>> = {
  preview_mode_required: '请先把运行模式切换为“预览”',
  no_latest_turn: '当前没有可整理的最近一轮',
  already_compacted: '最近一轮已经是检查点，无需再次整理',
}

function formatPreviewOutcome(outcome: ReshapePreview): string {
  return [
    '## 重塑上下文预览（未应用）',
    '',
    `- 范围：最近一轮第 ${outcome.turn} 轮，seq ${outcome.startSeq}–${outcome.endSeq}（${outcome.shadowedNodes} 个节点）`,
    `- 估算 token：被替换内容 ${outcome.shadowedTokens} → 检查点 ${outcome.framedSummaryTokens}`,
    `- 摘要模型：${outcome.provider} / ${outcome.model}，耗时 ${outcome.elapsedMs} ms`,
    '- **这只是候选：没有改动当前模型上下文，也没有提交检查点。**',
    '- 说明：DSH 会把本次命令和上面的候选文本记入会话日志；它不属于模型上下文。',
    '',
    '---',
    '',
    outcome.checkpointText,
  ].join('\n')
}

function textOf(blocks: readonly { readonly type: string; readonly text?: string }[]): string {
  return blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('')
}

/**
 * The exact visible reply text DSH will later place in a subagent's
 * `subagent-settled` notice. Its assistant-output fold keeps text blocks in
 * order and joins them without an inserted separator, matching `textOf`.
 * A missing or non-assistant event yields an empty string (no handoff entry).
 */
function visibleReplyText(
  session: Session,
  events: readonly SessionEvent[],
  range: TurnRange,
): string {
  const event = events.find(candidate => candidate.seq === range.end)
  if (event === undefined) return ''
  const message = session.deriveEventMessage(event)
  if (message === null || message.role !== 'assistant') return ''
  return textOf(message.content)
}

function* selectedToolResults(session: Session, events: readonly SessionEvent[], range: TurnRange) {
  const selected = new Set(range.shadowedSeqs)
  for (const event of events) {
    if (event.type !== 'tool/result' || !selected.has(event.seq)) continue
    const message = session.deriveEventMessage(event)
    if (message?.role === 'tool') yield message
  }
}

function answerUnitIsTooSmall(
  session: Session,
  events: readonly SessionEvent[],
  range: TurnRange,
): boolean {
  return isReplySummaryTooShort(visibleReplyText(session, events, range))
    && !hasLargeToolEvidence(selectedToolResults(session, events, range))
}

function sidebarCandidateFromPreview(result: PreviewCompactionResult): SidebarCandidate {
  return {
    startSeq: Number(result.startSeq),
    endSeq: Number(result.endSeq),
    shadowedSeqs: result.shadowedSeqs.map(Number),
    shadowedTokenCount: Math.max(0, Math.round(result.shadowedTokenCount)),
    shadowedRouteTokenCount: Math.max(0, Math.round(result.shadowedRouteTokenCount)),
    framedSummaryTokenCount: Math.max(0, Math.round(result.framedSummaryTokenCount)),
    summary: result.summary as unknown[],
    provider: result.provider,
    model: result.model,
    ...(result.maxTokens === undefined ? {} : { maxTokens: Math.max(0, Math.round(result.maxTokens)) }),
    ...(result.usage === undefined ? {} : { usage: result.usage as unknown as Record<string, unknown> }),
  }
}

function appendSidebarQuietly(ctx: Context, session: Session, record: SidebarRecord): void {
  try {
    appendSidebarRecord(session, record)
  } catch {
    // Sidebar telemetry must never break an actual checkpoint transaction.
    ctx.logger.warn('reshape-context: sidebar progress record was not accepted')
  }
}

/**
 * Shared by every engine instance in this process. A real Web profile mounts
 * both a host-level engine and one inside the active agent preset, so only
 * the first listener may commit the one automatic answer-unit compression.
 */
const claimedTurnStoppingEvents = new WeakSet<object>()

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

export class ReshapeContextEngine extends BasicCompactionEngine {
  static override inject = BasicCompactionEngine.inject

  /**
   * The inherited static Config is typed as Basic's own schema. At runtime
   * Cordis validates with this narrower schema; the cast only reconciles the
   * intentional static-side difference after DSH's module augmentation.
   */
  static override Config = Config as unknown as typeof BasicCompactionEngine.Config

  readonly reshapeConfig: ResolvedReshapeContextConfig

  /** The raw config passed by Cordis: volatile fields keep their live references. */
  private readonly liveSource: ReshapeContextConfig

  /** Strategy facts attached to the summary array returned by the transaction. */
  private readonly observations = new WeakMap<readonly object[], SummaryObservation>()

  /**
   * Last budget plan announced for an attempt's deadline signal. The plan is
   * captured before the provider call, so failure branches can report it even
   * when no SummaryResult (and therefore no observations entry) exists.
   * WeakMap entries disappear with their per-attempt signal.
   */
  private readonly attemptedBudgets = new WeakMap<AbortSignal, SummaryBudgetPlan>()

  private failedBudgetTrace(signal: AbortSignal | undefined): Partial<AttemptRecord> {
    if (signal === undefined) return {}
    const budget = this.attemptedBudgets.get(signal)
    return budget === undefined ? {} : budgetTrace(budget)
  }

  constructor(ctx: Context, config: ReshapeContextConfig = {}) {
    const resolved = resolveConfig(config)
    super(ctx, {
      auto: false,
      maxTokens: resolved.maxOutputTokens,
      summarizationProvider: resolved.summarizationProvider,
      summarizationModel: resolved.summarizationModel,
    })
    this.reshapeConfig = resolved
    this.liveSource = config

    // The host-level row is the one DSH exposes to the settings form. Share
    // its live values with the preset-level engines that observe the same
    // turn-stopping event. Direct constructors (tests) simply use their own
    // config when no provider exists in this context.
    if (ctx.get(RESHAPE_CONTROL_SERVICE) === undefined) {
      const view: ReshapeContextControlView = {
        snapshot: () => snapshotFromConfig(this.liveSource),
      }
      ctx.provide(RESHAPE_CONTROL_SERVICE, view)
      this.registerPreviewCommand()
      this.registerReviewCommands()
      this.registerInspectorProjection()
      this.registerSidebarProjection()
      this.registerCompareProjection()
      this.registerRecallTool()
    }

    const effective = this.currentConfig()
    traceDiagnostic({
      event: 'engine-constructed',
      mode: effective.mode,
      enabled: effective.enabled,
      maxOutputTokens: effective.maxOutputTokens,
      summaryBudgetMode: effective.summaryBudgetMode,
      compressionLevel: effective.compressionLevel,
      timeoutMs: effective.timeoutMs,
    })

    // Always listen: `enabled` is volatile and may be toggled on the control
    // page without restarting the plugin.
    ctx.on('agent/turn-stopping', async (payload) => {
      await this.onTurnStopping(payload.agent, payload.turn, payload.signal, payload)
    })

    // There is exactly one automatic compression trigger: the turn-ending
    // answer-unit path above. Never enable Basic's whole-history `auto` path.
    // This pre-step listener is only the same-process subagent-reply handoff.
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      if (decision.kind !== 'enter' || payload.signal.aborted || !this.currentConfig().enabled) return decision
      // A child's final answer was already condensed once, inside its own
      // session. Its settlement notice enters this parent as a user message,
      // so the normal turn-end answer scope would never touch it. Replace only
      // the closing text before the request is admitted; the notice header,
      // structured result, diagnostics and source remain intact.
      let changed = false
      const messages = decision.messages.map((message) => {
        const rewritten = rewriteSubagentSettledMessage(message)
        if (rewritten === null) return message
        changed = true
        return rewritten
      })
      return changed ? { ...decision, messages } : decision
    })
  }

  /**
   * Register one user-only slash command on the primary engine. The UI invokes
   * it through DSH's normal command gateway, so no plugin-private transport is
   * introduced. A preview never appends compaction lifecycle or surface events.
   */
  private registerPreviewCommand(): void {
    const commands = this.ctx.get('commands')
    if (commands === undefined) return
    this.ctx.effect(() => commands.register({
      name: 'reshape-preview',
      description: 'Preview reshaping the latest turn without changing the context',
      handler: async (invocation) => {
        try {
          const outcome = await this.previewNow(invocation.agent, invocation.signal)
          if (outcome.kind === 'skipped') {
            const reason = PREVIEW_SKIP_TEXT[outcome.reason] ?? `当前原因：${outcome.reason}`
            return { kind: 'success', text: `未生成预览：${reason}。当前上下文没有改变。` }
          }
          return { kind: 'success', text: formatPreviewOutcome(outcome) }
        } catch (error: unknown) {
          return {
            kind: 'error',
            text: `无法生成预览：${describeError(error)}。当前上下文没有改变。`,
          }
        }
      },
    }), 'reshape-context: read-only preview command')
  }

  /**
   * User-initiated review decisions use the normal command gateway. They are
   * additive slash commands, so no private browser transport is introduced.
   * Adopt commits the stored preview text; Retry only generates a replacement;
   * Discard only invalidates the draft. The sidebar buttons call these names.
   */
  private registerReviewCommands(): void {
    const commands = this.ctx.get('commands')
    if (commands === undefined) return
    const register = (
      name: string,
      description: string,
      handler: (invocation: { agent: Agent; signal: AbortSignal; commandId: CommandId }) =>
        Promise<{ kind: 'success' | 'error'; text: string }>,
    ): void => {
      this.ctx.effect(() => commands.register({
        name,
        description,
        handler: async invocation => handler(invocation),
      }), `reshape-context: ${name} review command`)
    }
    register('reshape-adopt', 'Adopt the reviewed manual reshape candidate', invocation =>
      this.adoptManualCandidate(invocation.agent, invocation.commandId, invocation.signal))
    register('reshape-retry', 'Generate a fresh manual reshape candidate without applying it', async invocation => {
      if (this.currentConfig().mode !== 'manual') {
        return { kind: 'error', text: '请先把运行模式切换为“手动”。' }
      }
      try {
        const outcome = await invocation.agent.runMaintenance(async agentSignal => {
          const operationSignal = AbortSignal.any([agentSignal, invocation.signal])
          return await this.generateManualCandidate(invocation.agent, null, operationSignal)
        })
        if (outcome.kind === 'ready') return { kind: 'success', text: '已生成新的候选，等待你采用或放弃。' }
        return { kind: 'error', text: `未生成候选：${outcome.reason}。` }
      } catch (error: unknown) {
        return { kind: 'error', text: `无法重试：${this.reviewFailureText(error, invocation.signal.aborted)}` }
      }
    })
    register('reshape-discard', 'Discard the reviewed manual reshape candidate', invocation =>
      this.discardManualCandidate(invocation.agent, invocation.signal))
  }

  private reviewFailureText(error: unknown, aborted: boolean): string {
    const reason = classifyFailure(unwrapManualCause(error), { timedOut: false, aborted })
    const labels: Record<string, string> = {
      busy: '当前有任务在运行，请等它结束后再试',
      changed: '当前轮或上下文已经变化，候选已失效，请重试',
      cancelled: '操作已取消',
      timeout: '处理超时',
      persistence: '保存结果失败',
    }
    return labels[reason] ?? '本地压缩器未能完成这次操作'
  }

  /**
   * Generate one manual candidate without committing anything. This runs
   * before turn/end from the serial turn-stopping hook, or inside an explicit
   * Retry command's maintenance scope. Only the ignorable sidebar record is
   * appended; the model-visible surface and compaction lifecycle are untouched.
   */
  private async generateManualCandidate(
    agent: Agent,
    requestedTurn: number | null,
    signal: AbortSignal,
  ): Promise<{ kind: 'ready' | 'skipped' | 'failed'; reason?: string }> {
    const attemptId = randomUUID()
    const startedAt = performance.now()
    const startedWallMs = Date.now()
    const settings = this.currentConfig()
    const base = (extra: Partial<AttemptRecord> = {}): AttemptRecord => ({
      attemptId,
      sessionId: String(agent.session.id),
      trigger: 'manual',
      turn: null,
      outcome: 'skipped',
      reason: 'unknown',
      elapsedMs: Math.round(performance.now() - startedAt),
      ...extra,
    })
    const record = (extra: { state: SidebarRecord['state']; [key: string]: unknown }): void => {
      appendSidebarRecord(agent.session, {
        version: 1,
        kind: 'attempt',
        attemptId,
        mode: 'manual',
        turn: requestedTurn,
        startedAtMs: startedWallMs,
        elapsedMs: Math.round(performance.now() - startedAt),
        ...extra,
      } as SidebarRecord)
    }
    if (signal.aborted) {
      record({ state: 'skipped', reason: 'cancelled' })
      logAttempt(this.ctx, base({ reason: 'cancelled' }))
      return { kind: 'skipped', reason: 'cancelled' }
    }

    let range: TurnRange | null = null
    let deadline: Deadline | undefined
    try {
      record({ state: 'running' })
      const events = await agent.session.readEvents()
      range = requestedTurn === null
        ? selectLatestReplyRange(agent.session, events)
        : selectCurrentReplyRange(agent.session, events, requestedTurn)
      if (range === null) {
        const reason = requestedTurn === null ? 'no_latest_turn' : 'no_current_turn_surface'
        record({ state: 'skipped', reason })
        logAttempt(this.ctx, base({ reason }))
        return { kind: 'skipped', reason }
      }
      if (isCompactedCheckpointRange(events, range)) {
        record({ state: 'skipped', reason: 'already_compacted' })
        logAttempt(this.ctx, base({ reason: 'already_compacted', turn: range.turn }))
        return { kind: 'skipped', reason: 'already_compacted' }
      }
      const rejection = checkTurnRange(agent.session, range)
      if (rejection !== null) {
        record({ state: 'skipped', reason: rejection })
        logAttempt(this.ctx, base({ reason: rejection, turn: range.turn }))
        return { kind: 'skipped', reason: rejection }
      }
      if (answerUnitIsTooSmall(agent.session, events, range)) {
        record({ state: 'skipped', reason: 'reply_too_short' })
        logAttempt(this.ctx, base({ reason: 'reply_too_short', turn: range.turn }))
        return { kind: 'skipped', reason: 'reply_too_short' }
      }

      deadline = createDeadline(signal, settings.timeoutMs)
      const result = await previewSurfaceRegion(
        this.transactionDependencies(attemptId),
        agent.session,
        range.start,
        range.end,
        agent,
        deadline.signal,
      )
      deadline.signal.throwIfAborted()
      const candidate = sidebarCandidateFromPreview(result)
      const observation = this.observations.get(result.summary)
      record({
        state: 'ready',
        turn: range.turn,
        candidate,
        provider: candidate.provider,
        model: candidate.model,
        shadowedNodes: candidate.shadowedSeqs.length,
        summaryChars: sidebarSummaryText(candidate.summary).length,
      })
      logAttempt(this.ctx, base({
        outcome: 'previewed',
        reason: 'awaiting_review',
        turn: range.turn,
        startSeq: Number(range.start),
        endSeq: Number(range.end),
        shadowedNodes: range.shadowedSeqs.length,
        shadowedTokens: candidate.shadowedTokenCount,
        ...(observation === undefined ? {} : observationTrace(observation)),
      }))
      return { kind: 'ready' }
    } catch (error: unknown) {
      const aborted = signal.aborted
      const timedOut = deadline?.timedOut() ?? false
      const reason = classifyFailure(error, { timedOut, aborted })
      try {
        record({ state: 'failed', reason, ...(range === null ? {} : { turn: range.turn }) })
      } catch {
        appendSidebarQuietly(this.ctx, agent.session, {
          version: 1,
          kind: 'attempt',
          attemptId,
          mode: 'manual',
          turn: range?.turn ?? requestedTurn,
          state: 'failed',
          reason,
          startedAtMs: startedWallMs,
        })
      }
      logAttempt(this.ctx, base({
        outcome: 'failed',
        reason,
        turn: range?.turn ?? null,
        ...(range === null ? {} : {
          startSeq: Number(range.start),
          endSeq: Number(range.end),
          shadowedNodes: range.shadowedSeqs.length,
        }),
        ...this.failedBudgetTrace(deadline?.signal),
        error: describeError(error),
      }))
      return { kind: 'failed', reason }
    } finally {
      deadline?.dispose()
    }
  }

  /**
   * Commit the exact reviewed draft, after revalidating that its selected span
   * is still the latest turn's current surface. No new model call is made.
   */
  private async adoptManualCandidate(
    agent: Agent,
    commandId: CommandId,
    signal: AbortSignal,
  ): Promise<{ kind: 'success' | 'error'; text: string }> {
    const startedAt = performance.now()
    if (this.currentConfig().mode !== 'manual') {
      return { kind: 'error', text: '请先把运行模式切换为“手动”，再采用候选。' }
    }
    try {
      return await agent.runMaintenance(async agentSignal => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        const session = agent.session
        const events = await session.readEvents()
        const pending = deriveSidebarState(events).pending
        if (pending === null) {
          return { kind: 'error' as const, text: '没有等待采用的候选；请先重试。' }
        }
        const elapsedMs = Math.round(performance.now()- startedAt)
        const finish = (state: 'adopted' | 'stale' | 'failed', reason?: string, extra: Record<string, unknown> = {}): void => {
          appendSidebarQuietly(this.ctx, session, {
            version: 1,
            kind: 'attempt',
            attemptId: pending.attemptId,
            mode: 'manual',
            turn: pending.turn,
            state,
            elapsedMs: pending.elapsedMs,
            provider: pending.provider,
            model: pending.model,
            shadowedNodes: pending.shadowedNodes,
            summaryChars: pending.summaryChars,
            ...(reason === undefined ? {} : { reason }),
            ...extra,
          } as SidebarRecord)
        }
        const latest = selectLatestReplyRange(session, events)
        const rejection = latest === null ? null : checkTurnRange(session, latest)
        if (latest === null || rejection !== null || latest.turn !== pending.turn
          || Number(latest.start) !== pending.candidate.startSeq
          || Number(latest.end) !== pending.candidate.endSeq
          || !latest.shadowedSeqs.every((seq, index) => Number(seq) === pending.candidate.shadowedSeqs[index])) {
          finish('stale', latest === null ? 'no_latest_turn' : 'context_changed')
          await this.flushReviewState(session)
          return { kind: 'error' as const, text: '候选已过期：当前轮或上下文已经变化，请重试。' }
        }
        const replyText = visibleReplyText(session, events, latest)
        operationSignal.throwIfAborted()
        try {
          const result = await commitPreviewSurfaceRegion(
            this.transactionDependencies(pending.attemptId),
            session,
            pending.candidate as unknown as Omit<PreviewCompactionResult, 'checkpointMessage'>,
            {
              sourceCommandId: commandId,
              flush: async () => { await this.ctx.sessions.flush(session) },
            },
          )
          rememberReplySummary(String(session.id), replyText, textOf(result.summary))
          finish('adopted', undefined, {
            elapsedMs: pending.elapsedMs,
            provider: pending.provider,
            model: pending.model,
          })
          await this.flushReviewState(session)
          logAttempt(this.ctx, {
            attemptId: pending.attemptId,
            sessionId: String(session.id),
            trigger: 'manual',
            turn: pending.turn,
            outcome: 'compacted',
            reason: 'user_adopted',
            elapsedMs: pending.elapsedMs + elapsedMs,
            startSeq: Number(result.startSeq),
            endSeq: Number(result.endSeq),
            shadowedNodes: result.shadowedSeqs.length,
            shadowedTokens: result.shadowedTokenCount,
          })
          return { kind: 'success' as const, text: '已采用这份候选；当前轮已替换为你审核的检查点。' }
        } catch (error: unknown) {
          const reason = classifyFailure(unwrapManualCause(error), {
            timedOut: false,
            aborted: operationSignal.aborted,
          })
          finish(reason === 'changed' ? 'stale' : 'failed', reason)
          await this.flushReviewState(session)
          logAttempt(this.ctx, {
            attemptId: pending.attemptId,
            sessionId: String(session.id),
            trigger: 'manual',
            turn: pending.turn,
            outcome: 'failed',
            reason,
            elapsedMs: Math.round(performance.now() - startedAt),
            error: describeError(error),
          })
          return { kind: 'error' as const, text: `未采用：${this.reviewFailureText(error, operationSignal.aborted)}。当前上下文没有改动。` }
        }
      })
    } catch (error: unknown) {
      return { kind: 'error', text: `无法采用：${this.reviewFailureText(error, signal.aborted)}。当前上下文没有改动。` }
    }
  }

  private async discardManualCandidate(
    agent: Agent,
    signal: AbortSignal,
  ): Promise<{ kind: 'success' | 'error'; text: string }> {
    try {
      return await agent.runMaintenance(async agentSignal => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        operationSignal.throwIfAborted()
        const session = agent.session
        const pending = deriveSidebarState(await session.readEvents()).pending
        if (pending === null) return { kind: 'error' as const, text: '没有等待处理的候选。' }
        appendSidebarQuietly(this.ctx, session, {
          version: 1,
          kind: 'attempt',
          attemptId: pending.attemptId,
          mode: 'manual',
          turn: pending.turn,
          state: 'discarded',
          reason: 'user_discarded',
          elapsedMs: pending.elapsedMs,
          provider: pending.provider,
          model: pending.model,
          shadowedNodes: pending.shadowedNodes,
          summaryChars: pending.summaryChars,
        } as SidebarRecord)
        await this.flushReviewState(session)
        return { kind: 'success' as const, text: '已放弃这份候选；没有写入上下文。' }
      })
    } catch (error: unknown) {
      return { kind: 'error', text: `无法放弃：${this.reviewFailureText(error, signal.aborted)}。` }
    }
  }

  private async flushReviewState(session: Session): Promise<void> {
    const sessions = this.ctx.get('sessions')
    if (sessions !== undefined) await sessions.flush(session)
  }

  /**
   * Own the read-only display projection on the primary engine only. DSH's
   * registry completes synchronously in normal operation; Promise.resolve also
   * accepts the lightweight sync harness used by the unit tests. A disposal
   * before registration settles releases the handle immediately.
   */
  private registerInspectorProjection(): void {
    if (this.ctx.get('sessionProjections') === undefined) return
    this.ctx.effect(() => {
      let disposed = false
      let handle: { dispose?: () => Promise<void> } | undefined
      void Promise.resolve(this.ctx.sessionProjections.register(reshapeInspectorProjection)).then(
        (registered) => {
          if (disposed) {
            void registered?.dispose?.()
            return
          }
          handle = registered
        },
        (error: unknown) => {
          this.ctx.logger.warn('reshape-context: inspector projection registration failed', error)
        },
      )
      return () => {
        disposed = true
        void handle?.dispose?.()
        handle = undefined
      }
    }, 'reshape-context: read-only inspector projection')
  }

  /**
   * Separate client-visible review projection. Unlike the read-only inspector,
   * this unit folds our ignorable plugin records for progress and pending
   * decisions. It is excluded from session summaries and never alters context.
   */
  private registerSidebarProjection(): void {
    if (this.ctx.get('sessionProjections') === undefined) return
    this.ctx.effect(() => {
      let disposed = false
      let handle: { dispose?: () => Promise<void> } | undefined
      void Promise.resolve(this.ctx.sessionProjections.register(reshapeSidebarProjection)).then(
        (registered) => {
          if (disposed) {
            void registered?.dispose?.()
            return
          }
          handle = registered
        },
        () => {
          this.ctx.logger.warn('reshape-context: sidebar projection registration failed')
        },
      )
      return () => {
        disposed = true
        void handle?.dispose?.()
        handle = undefined
      }
    }, 'reshape-context: sidebar progress and review projection')
  }

  /**
   * Client-visible, summary-excluded context comparison. It is loaded only
   * when the settings page asks for one selected conversation and never feeds
   * the model or changes the inspector projection's state version.
   */
  private registerCompareProjection(): void {
    if (this.ctx.get('sessionProjections') === undefined) return
    this.ctx.effect(() => {
      let disposed = false
      let handle: { dispose?: () => Promise<void> } | undefined
      void Promise.resolve(this.ctx.sessionProjections.register(reshapeContextCompareProjection)).then(
        (registered) => {
          if (disposed) {
            void registered?.dispose?.()
            return
          }
          handle = registered
        },
        () => {
          this.ctx.logger.warn('reshape-context: context comparison projection registration failed')
        },
      )
      return () => {
        disposed = true
        void handle?.dispose?.()
        handle = undefined
      }
    }, 'reshape-context: on-demand context comparison projection')
  }

  /**
   * Register the explicit read-only recall tool once on the primary engine.
   * Every registry view inherits it; preset engines must not register a second
   * conflicting definition. Missing tools/commands services are tolerated by
   * the lightweight test and host compositions.
   */
  private registerRecallTool(): void {
    const tools = this.ctx.get('tools')
    if (tools === undefined) return
    this.ctx.effect(
      () => tools.register(createRecallTool()),
      'reshape-context: read-only original recall tool',
    )
  }

  /**
   * Resolve the values that govern the next attempt. The host-level engine
   * publishes the settings-backed live controls; every instance uses that
   * shared snapshot so toggles and parameters stay consistent across presets.
   */
  private currentConfig(): ResolvedReshapeContextConfig {
    const control = this.ctx.get(RESHAPE_CONTROL_SERVICE)
    if (control === undefined) {
      return {
        ...this.reshapeConfig,
        ...snapshotFromConfig(this.liveSource),
      }
    }
    return { ...this.reshapeConfig, ...control.snapshot() }
  }

  /**
   * Build the transaction dependencies against OUR summarize hook. The
   * upstream vendor code owns replay validation, marker ordering, and surface
   * mutation; this supplies provider callbacks and counts-only accounting.
   */
  private transactionDependencies(attemptId: string): RegionDependencies {
    const costs = costRecorder(this.ctx, attemptId)
    return {
      meter: this.ctx.tokenMeter,
      onCommitted: costs.committed,
      summarize: (input, owner, abort) => this.summarizeReply(input, owner, abort, costs.call),
      recover: (error, owner, sourceEventSeqs, signal) => this.ctx.waterfall(
        'compaction/summary-error',
        {
          session: owner.session,
          sourceEventSeqs,
          error,
          ...(signal === undefined ? {} : { signal }),
        },
        () => false,
      ),
    }
  }

  /**
   * The only compression summarizer: routing, budget planning, staged calls
   * and the validation-driven repair budget all live in this answer-unit
   * scene. It deliberately has no legacy checkpoint or free-text fallback.
   */
  protected async summarizeReply(
    input: SummarizationInput,
    agent: Agent,
    signal?: AbortSignal,
    observe?: UsageObserver,
  ): Promise<SummaryResult> {
    if (signal?.aborted === true) signal.throwIfAborted()
    const stagingBudget = createSummaryStagingBudget(this.currentConfig())
    const recordBudget = (plan: SummaryBudgetPlan): void => {
      if (signal !== undefined) this.attemptedBudgets.set(signal, plan)
    }
    const outcome = await createReplySummaryOutcome(
      this.ctx,
      this.currentConfig(),
      input,
      agent,
      signal,
      recordBudget,
      stagingBudget,
      observe,
    )
    if (isSignalAborted(signal)) signal!.throwIfAborted()
    this.observations.set(outcome.result.summary, outcome.observation)
    return outcome.result
  }

  /**
   * There is exactly one automatic compression trigger: our serial
   * `agent/turn-stopping` path. Basic's public automatic entry point remains
   * disabled so pressure/overflow/model-switch callers cannot re-enter a
   * second, whole-history compression pipeline.
   */
  override async compactIfNeeded(
    _agent: Agent,
    _trigger: CompactionTrigger,
    _signal: AbortSignal,
  ): Promise<CompactionResult | null> {
    return null
  }

  /**
   * Automatic entry point. It is called from DSH's awaited serial
   * `agent/turn-stopping` hook, before `turn/end` is appended. Failure is
   * stated in the diagnostic log and must never block the turn from closing.
   */
  private async onTurnStopping(
    agent: Agent,
    turn: number,
    signal: AbortSignal,
    event?: object,
  ): Promise<void> {
    const attemptId = randomUUID()
    const startedAt = performance.now()
    const sessionId = String(agent.session.id)
    const base = (extra: Partial<AttemptRecord> = {}): AttemptRecord => ({
      attemptId,
      sessionId,
      trigger: 'turn-stopping',
      turn,
      outcome: 'skipped',
      reason: 'unknown',
      elapsedMs: Math.round(performance.now() - startedAt),
      ...extra,
    })

    const settings = this.currentConfig()
    if (settings.mode === 'preview') {
      logAttempt(this.ctx, base({ reason: 'preview_only' }))
      return
    }

    // DSH dispatches turn-stopping serially with one shared payload to every
    // listener. Host-level and preset-level engines both observe it. Claim the
    // event before the first awaited summary call: if that call fails, the
    // second instance must not spend the same retry again (nor repeat an
    // already successful compaction). A fresh turn-stopping event is a new
    // object and can still try again.
    if (event !== undefined) {
      if (claimedTurnStoppingEvents.has(event)) {
        logAttempt(this.ctx, base({ reason: 'claimed_by_other_engine' }))
        return
      }
      claimedTurnStoppingEvents.add(event)
    }

    // Manual mode now produces a read-only review draft at turn end. It uses
    // the same one-claim rule as automatic compaction so a host + preset pair
    // cannot generate two candidates for one turn.
    const explicitMode = readConfigValue(this.liveSource.mode, undefined)
    if (settings.mode === 'manual' && explicitMode === 'manual') {
      await this.generateManualCandidate(agent, turn, signal)
      return
    }
    if (!settings.enabled) {
      logAttempt(this.ctx, base({ reason: 'disabled' }))
      return
    }
    if (signal.aborted) {
      logAttempt(this.ctx, base({ reason: 'cancelled' }))
      return
    }

    const startedWallMs = Date.now()
    const progress = (state: 'running' | 'applied' | 'failed' | 'skipped', extra: Record<string, unknown> = {}): void => {
      appendSidebarQuietly(this.ctx, agent.session, {
        version: 1,
        kind: 'attempt',
        attemptId,
        mode: 'auto',
        turn,
        state,
        startedAtMs: startedWallMs,
        elapsedMs: Math.round(performance.now() - startedAt),
        ...extra,
      } as SidebarRecord)
    }

    let range: TurnRange | null = null
    let deadline: Deadline | undefined
    let replyText = ''
    try {
      const events = await agent.session.readEvents()
      range = selectCurrentReplyRange(agent.session, events, turn)
      if (range === null) {
        progress('skipped', { reason: 'no_current_turn_surface' })
        logAttempt(this.ctx, base({ reason: 'no_current_turn_surface' }))
        return
      }
      // More than one engine instance may observe the same scoped event in
      // DSH: the host-level row and a provider inside an agent preset. The
      // first listener compacts the turn; the next one must leave the
      // resulting checkpoint alone instead of summarizing the summary.
      if (isCompactedCheckpointRange(events, range)) {
        progress('skipped', { reason: 'already_compacted' })
        logAttempt(this.ctx, base({
          reason: 'already_compacted',
          startSeq: Number(range.start),
          endSeq: Number(range.end),
          shadowedNodes: range.shadowedSeqs.length,
        }))
        return
      }
      const rejection = checkTurnRange(agent.session, range)
      if (rejection !== null) {
        progress('skipped', {
          reason: rejection,
          shadowedNodes: range.shadowedSeqs.length,
        })
        logAttempt(this.ctx, base({
          reason: rejection,
          startSeq: Number(range.start),
          endSeq: Number(range.end),
          shadowedNodes: range.shadowedSeqs.length,
        }))
        return
      }
      replyText = visibleReplyText(agent.session, events, range)
      if (answerUnitIsTooSmall(agent.session, events, range)) {
        progress('skipped', {
          reason: 'reply_too_short',
          shadowedNodes: range.shadowedSeqs.length,
        })
        logAttempt(this.ctx, base({
          reason: 'reply_too_short',
          startSeq: Number(range.start),
          endSeq: Number(range.end),
          shadowedNodes: range.shadowedSeqs.length,
        }))
        return
      }

      let before: number | undefined
      let selected: number | undefined
      try {
        const measurement = this.ctx.tokenMeter.measure(agent.session)
        before = measurement.nodes.reduce((total, node) => total + node.tokens, 0)
        selected = measurement.nodes
          .slice(range.startIdx, range.endIdx + 1)
          .reduce((total, node) => total + node.tokens, 0)
      } catch {
        // The transaction's own prepare check is authoritative. Missing
        // metrics only make the diagnostic less rich; they never change scope.
      }
      if (selected !== undefined && selected <= 0) {
        progress('skipped', {
          reason: 'no_token_budget',
          shadowedNodes: range.shadowedSeqs.length,
          ...(before === undefined ? {} : { surfaceTokensBefore: Math.max(0, Math.round(before)) }),
        })
        logAttempt(this.ctx, base({
          reason: 'no_token_budget',
          startSeq: Number(range.start),
          endSeq: Number(range.end),
          shadowedNodes: range.shadowedSeqs.length,
          shadowedTokens: selected,
          ...(before === undefined ? {} : { surfaceTokensBefore: before }),
        }))
        return
      }

      deadline = createDeadline(signal, settings.timeoutMs)
      progress('running', {
        shadowedNodes: range.shadowedSeqs.length,
        ...(before === undefined ? {} : { surfaceTokensBefore: Math.max(0, Math.round(before)) }),
      })
      let result: CompactionResult
      try {
        result = await compactSurfaceRegion(
          this.transactionDependencies(attemptId),
          agent.session,
          range.start,
          range.end,
          agent,
          { owner: 'current-turn', stability: 'whole-surface' },
          deadline.signal,
        )
      } catch (error: unknown) {
        const flags = { timedOut: deadline.timedOut(), aborted: signal.aborted }
        const reason = classifyFailure(unwrapManualCause(error), flags)
        progress('failed', {
          reason,
          shadowedNodes: range.shadowedSeqs.length,
          ...(before === undefined ? {} : { surfaceTokensBefore: Math.max(0, Math.round(before)) }),
        })
        logAttempt(this.ctx, base({
          outcome: 'failed',
          reason,
          startSeq: Number(range.start),
          endSeq: Number(range.end),
          shadowedNodes: range.shadowedSeqs.length,
          ...(selected === undefined ? {} : { shadowedTokens: selected }),
          ...(before === undefined ? {} : { surfaceTokensBefore: before }),
          ...this.failedBudgetTrace(deadline.signal),
          error: describeError(error),
        }))
        return
      } finally {
        deadline.dispose()
      }

      const observation = this.observations.get(result.summary)
      // Only a successfully committed answer summary becomes the child's
      // handoff digest. A failed or skipped attempt leaves no entry, so the
      // parent naturally falls back to the child's original closing text.
      rememberReplySummary(sessionId, replyText, textOf(result.summary))
      let after: number | undefined
      try {
        const measurement = this.ctx.tokenMeter.measure(agent.session)
        after = measurement.nodes.reduce((total, node) => total + node.tokens, 0)
      } catch {
        // Logging the successful commit must not turn it into an error.
      }
      progress('applied', {
        shadowedNodes: range.shadowedSeqs.length,
        summaryChars: textOf(result.summary).length,
        ...(before === undefined ? {} : { surfaceTokensBefore: Math.max(0, Math.round(before)) }),
        ...(after === undefined ? {} : { surfaceTokensAfter: Math.max(0, Math.round(after)) }),
      })
      logAttempt(this.ctx, base({
        outcome: 'compacted',
        reason: 'ok',
        startSeq: Number(range.start),
        endSeq: Number(range.end),
        shadowedNodes: range.shadowedSeqs.length,
        ...(selected === undefined ? {} : { shadowedTokens: selected }),
        ...(before === undefined ? {} : { surfaceTokensBefore: before }),
        ...(after === undefined ? {} : { surfaceTokensAfter: after }),
        ...(observation === undefined ? {} : observationTrace(observation)),
      }))
    } catch (error: unknown) {
      progress('failed', {
        reason: classifyFailure(error, {
          timedOut: deadline?.timedOut() ?? false,
          aborted: signal.aborted,
        }),
        ...(range === null ? {} : { shadowedNodes: range.shadowedSeqs.length }),
      })
      logAttempt(this.ctx, base({
        outcome: 'failed',
        reason: classifyFailure(error, {
          timedOut: deadline?.timedOut() ?? false,
          aborted: signal.aborted,
        }),
        ...(range === null ? {} : {
          startSeq: Number(range.start),
          endSeq: Number(range.end),
          shadowedNodes: range.shadowedSeqs.length,
        }),
        error: describeError(error),
      }))
    }
  }

  /**
   * Dry-run the exact latest-turn selection that a manual apply would use.
   * This enters maintenance so the agent is idle and stable, but appends no
   * compaction lifecycle, summary, or replacement event. The preview is
   * intentionally ephemeral: only the command result carries it back to the
   * UI, while the committed session projection shows applied history.
   */
  async previewNow(agent: Agent, signal: AbortSignal): Promise<ReshapePreviewOutcome> {
    const attemptId = randomUUID()
    const startedAt = performance.now()
    const base = (extra: Partial<AttemptRecord> = {}): AttemptRecord => ({
      attemptId,
      sessionId: String(agent.session.id),
      trigger: 'preview',
      turn: null,
      outcome: 'skipped',
      reason: 'unknown',
      elapsedMs: Math.round(performance.now() - startedAt),
      ...extra,
    })
    const settings = this.currentConfig()
    signal.throwIfAborted()
    if (settings.mode !== 'preview') {
      logAttempt(this.ctx, base({ reason: 'preview_mode_required' }))
      return { kind: 'skipped', reason: 'preview_mode_required' }
    }

    const state: {
      range: TurnRange | null
      skipReason: string | undefined
      operationSignal?: AbortSignal
    } = { range: null, skipReason: undefined }
    try {
      const result = await agent.runMaintenance(async (agentSignal) => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        state.operationSignal = operationSignal
        operationSignal.throwIfAborted()
        const events = await agent.session.readEvents()
        state.range = selectLatestReplyRange(agent.session, events)
        if (state.range === null) {
          state.skipReason = 'no_latest_turn'
          return null
        }
        if (isCompactedCheckpointRange(events, state.range)) {
          state.skipReason = 'already_compacted'
          return null
        }
        const rejection = checkTurnRange(agent.session, state.range)
        if (rejection !== null) {
          state.skipReason = rejection
          return null
        }
        if (answerUnitIsTooSmall(agent.session, events, state.range)) {
          state.skipReason = 'reply_too_short'
          return null
        }
        return await previewSurfaceRegion(
          this.transactionDependencies(attemptId),
          agent.session,
          state.range.start,
          state.range.end,
          agent,
          operationSignal,
        )
      })

      const range = state.range
      if (result === null) {
        const reason = state.skipReason ?? 'no_action'
        logAttempt(this.ctx, base({
          reason,
          turn: range?.turn ?? null,
          ...(range === null ? {} : {
            startSeq: Number(range.start),
            endSeq: Number(range.end),
            shadowedNodes: range.shadowedSeqs.length,
          }),
        }))
        return { kind: 'skipped', reason }
      }

      const observation = this.observations.get(result.summary)
      const elapsedMs = Math.round(performance.now() - startedAt)
      const preview: ReshapePreview = {
        kind: 'previewed',
        startSeq: Number(result.startSeq),
        endSeq: Number(result.endSeq),
        turn: range?.turn ?? 0,
        shadowedNodes: result.shadowedSeqs.length,
        shadowedTokens: result.shadowedTokenCount,
        framedSummaryTokens: result.framedSummaryTokenCount,
        elapsedMs,
        provider: result.provider,
        model: result.model,
        checkpointText: textOf(result.checkpointMessage.content),
        summaryText: textOf(result.summary),
      }
      logAttempt(this.ctx, base({
        outcome: 'previewed',
        reason: 'ok',
        turn: preview.turn,
        startSeq: preview.startSeq,
        endSeq: preview.endSeq,
        shadowedNodes: preview.shadowedNodes,
        shadowedTokens: preview.shadowedTokens,
        ...(observation === undefined ? {} : observationTrace(observation)),
      }))
      return preview
    } catch (error: unknown) {
      const range = state.range
      logAttempt(this.ctx, base({
        outcome: 'failed',
        reason: classifyFailure(error, { timedOut: false, aborted: signal.aborted }),
        turn: range?.turn ?? null,
        ...(range === null ? {} : {
          startSeq: Number(range.start),
          endSeq: Number(range.end),
          shadowedNodes: range.shadowedSeqs.length,
        }),
        ...this.failedBudgetTrace(state.operationSignal),
        error: describeError(error),
      }))
      throw error
    }
  }

  /**
   * `/compact` asks the compaction service for `compactNow`. In DSH the
   * stock implementation selects the oldest prefix; this override selects the
   * latest turn suffix instead and makes a second invocation idempotent.
   */
  override async compactNow(
    agent: Agent,
    signal: AbortSignal,
    sourceCommandId?: CommandId,
  ): Promise<CompactionResult | null> {
    const attemptId = randomUUID()
    const startedAt = performance.now()
    const sessionId = String(agent.session.id)
    const base = (extra: Partial<AttemptRecord> = {}): AttemptRecord => ({
      attemptId,
      sessionId,
      trigger: 'manual',
      turn: null,
      outcome: 'skipped',
      reason: 'unknown',
      elapsedMs: Math.round(performance.now() - startedAt),
      ...extra,
    })

    const state: {
      range: TurnRange | null
      skipReason: string | undefined
      operationSignal?: AbortSignal
      replyText?: string
    } = {
      range: null,
      skipReason: undefined,
    }
    signal.throwIfAborted()

    try {
      if (this.currentConfig().mode === 'preview') {
        logAttempt(this.ctx, base({ reason: 'preview_only' }))
        return null
      }
      const result = await agent.runMaintenance(async (agentSignal) => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        state.operationSignal = operationSignal
        try {
          operationSignal.throwIfAborted()
          const events = await agent.session.readEvents()
          state.range = selectLatestReplyRange(agent.session, events)
          if (state.range === null) {
            state.skipReason = 'no_latest_turn'
            return null
          }
          if (isCompactedCheckpointRange(events, state.range)) {
            state.skipReason = 'already_compacted'
            return null
          }
          const rejection = checkTurnRange(agent.session, state.range)
          if (rejection !== null) {
            state.skipReason = rejection
            return null
          }
          state.replyText = visibleReplyText(agent.session, events, state.range)
          if (answerUnitIsTooSmall(agent.session, events, state.range)) {
            state.skipReason = 'reply_too_short'
            return null
          }

          return await compactSurfaceRegion(
            this.transactionDependencies(attemptId),
            agent.session,
            state.range.start,
            state.range.end,
            agent,
            {
              owner: null,
              stability: 'selected-span',
              ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
              flush: async () => {
                await this.ctx.sessions.flush(agent.session)
              },
            },
            operationSignal,
          )
        } catch (error: unknown) {
          if (agentSignal.aborted && operationSignal.reason === agentSignal.reason) {
            throw new ManualCompactionError(
              'cancelled',
              'manual reshape compaction was cancelled',
              { cause: error },
            )
          }
          operationSignal.throwIfAborted()
          throw error
        }
      })

      if (result === null) {
        const range = state.range
        const currentTurn = range === null ? null : range.turn
        logAttempt(this.ctx, base({
          reason: state.skipReason ?? 'no_action',
          turn: currentTurn,
          ...(range === null ? {} : {
            startSeq: Number(range.start),
            endSeq: Number(range.end),
            shadowedNodes: range.shadowedSeqs.length,
          }),
        }))
        return null
      }

      const range = state.range
      rememberReplySummary(sessionId, state.replyText ?? '', textOf(result.summary))
      const observation = this.observations.get(result.summary)
      logAttempt(this.ctx, base({
        outcome: 'compacted',
        reason: 'ok',
        turn: range?.turn ?? null,
        ...(range === null ? {} : {
          startSeq: Number(range.start),
          endSeq: Number(range.end),
          shadowedNodes: range.shadowedSeqs.length,
          shadowedTokens: result.shadowedTokenCount,
        }),
        ...(observation === undefined ? {} : observationTrace(observation)),
      }))
      return result
    } catch (error: unknown) {
      const range = state.range
      const reason = classifyFailure(unwrapManualCause(error), {
        timedOut: false,
        aborted: signal.aborted,
      })
      logAttempt(this.ctx, base({
        outcome: 'failed',
        reason,
        turn: range?.turn ?? null,
        ...(range === null ? {} : {
          startSeq: Number(range.start),
          endSeq: Number(range.end),
          shadowedNodes: range.shadowedSeqs.length,
        }),
        ...this.failedBudgetTrace(state.operationSignal),
        error: describeError(error),
      }))
      if (error instanceof ManualCompactionError) throw error
      // runMaintenance admission failures (agent awake/queued work) are busy.
      if (signal.aborted) throw error
      throw new ManualCompactionError(
        'busy',
        'manual reshape compaction requires an idle agent with no waking queued work',
        { cause: error },
      )
    }
  }
}

/** Manual transaction errors wrap the root validation error as their cause. */
function unwrapManualCause(error: unknown): unknown {
  if (error instanceof ManualCompactionError && error.cause !== undefined) {
    return error.cause
  }
  return error
}

export default ReshapeContextEngine
