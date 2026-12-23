/** Small, structured log records for every automatic/manual attempt. */

import { appendFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import {
  CheckpointInvalidError,
  StagedSummaryBudgetError,
  SummaryFallbackError,
  type PrecompactionObservation,
} from './summarize.ts'

export interface AttemptRecord {
  readonly attemptId: string
  readonly sessionId: string
  /** Historic values are retained only so earlier diagnostic logs still parse. */
  readonly trigger: 'turn-stopping' | 'manual' | 'pressure' | 'model-switch' | 'context-overflow' | 'preview'
  readonly turn: number | null
  /** `previewed` means a candidate was generated for display; nothing was applied. */
  readonly outcome: 'compacted' | 'previewed' | 'skipped' | 'failed'
  readonly reason: string
  readonly elapsedMs: number
  readonly startSeq?: number
  readonly endSeq?: number
  readonly shadowedNodes?: number
  readonly shadowedTokens?: number
  readonly surfaceTokensBefore?: number
  readonly surfaceTokensAfter?: number
  /** Legacy pressure/overflow attempt fields kept only for old log compatibility. */
  readonly thresholdTokens?: number
  readonly totalTokensBefore?: number
  readonly totalTokensAfter?: number
  readonly belowThreshold?: boolean
  readonly strategy?: string
  readonly attempts?: number
  /**
   * Structured-output diagnostics from the successful summary outcome:
   * validation issues in the first raw output, zero after the accepted output,
   * and UTF-16 characters in that accepted raw output. Counts only; never log
   * summary text here. Omitted for outcomes without structured observations.
   */
  readonly initialIssues?: number
  readonly finalIssues?: number
  readonly rawOutputChars?: number
  /**
   * Last selected plan, announced after routing and before the first provider
   * call. Successes use the observation; failures/cancellations recover the
   * same plan from this attempt's signal. Records that fail before any plan was
   * announced (for example no_route, disabled or no selection) omit all six.
   */
  readonly summaryBudgetMode?: 'auto' | 'fixed'
  readonly compressionLevel?: 'light' | 'balanced' | 'deep'
  readonly sourceTokensEstimated?: number
  readonly summaryTargetTokens?: number
  readonly summaryEffectiveMaxTokens?: number
  readonly summaryConfiguredMaxTokens?: number
  /**
   * Counts-only account of context-window staging for a smaller routed model.
   * Present only when auxiliary calls extracted/reduced evidence notes. Never
   * contains raw notes, transcript excerpts, reasoning or the final summary.
   */
  readonly precompaction?: PrecompactionObservation
  readonly error?: string
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function errorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.length > 800 ? `${text.slice(0, 800)}…` : text
}

/**
 * Classify the end of a transaction from its real error object. This is only
 * for diagnostics; the transaction itself never retries a failed commit.
 */
export function classifyFailure(
  error: unknown,
  flags: { timedOut: boolean; aborted: boolean },
): string {
  if (flags.timedOut) return 'timeout'
  if (flags.aborted) return 'cancelled'
  const code = errorCode(error)
  if (error instanceof StagedSummaryBudgetError) return 'staged_budget_exhausted'
  if (error instanceof SummaryFallbackError && error.fallback instanceof StagedSummaryBudgetError) {
    return 'staged_budget_exhausted'
  }
  if (code === 'CHECKPOINT_INVALID') return 'checkpoint_invalid'
  if (code === 'SUMMARY_FALLBACK_FAILED') {
    if (error instanceof SummaryFallbackError && error.primary instanceof CheckpointInvalidError) {
      return 'checkpoint_invalid_fallback_failed'
    }
    return 'summary_failed'
  }
  if (code === 'MAX_TOKENS') return 'summary_truncated'
  if (code === 'busy' || code === 'cancelled' || code === 'changed' || code === 'summary'
    || code === 'commit' || code === 'persistence') {
    return code
  }
  const message = errorMessage(error)
  if (/summary is not smaller than the shadowed content/i.test(message)) return 'summary_not_smaller'
  if (/surface changed|no longer a valid replacement target|selected span changed/i.test(message)) {
    return 'changed'
  }
  if (/already an active compaction|compaction is already active/i.test(message)) return 'busy'
  if (/abort|cancel/i.test(message) && (error instanceof Error && error.name === 'AbortError')) {
    return 'cancelled'
  }
  if (/no provider\/model available/i.test(message)) return 'no_route'
  if (code !== undefined) return `error_${code.toLowerCase()}`
  return 'failed'
}

export function logAttempt(ctx: Context, record: AttemptRecord): void {
  ctx.logger.info(`reshape-context ${JSON.stringify(record)}`)
  traceDiagnostic({ event: 'attempt', ...record })
}

export function describeError(error: unknown): string {
  return errorMessage(error)
}

/**
 * The normal DSH CLI keeps info-level logger output out of stderr. Set
 * DSH_RESHAPE_TRACE_FILE to a file path when diagnosing an isolated install;
 * each lifecycle/diagnostic JSON line is appended there without changing the
 * model-visible session.
 */
export function traceDiagnostic(record: Record<string, unknown>): void {
  const path = process.env.DSH_RESHAPE_TRACE_FILE
  if (!path) return
  try {
    appendFileSync(path, `${JSON.stringify({ time: new Date().toISOString(), ...record })}\n`, 'utf8')
  } catch {
    // Diagnostics must never change compaction behaviour.
  }
}
