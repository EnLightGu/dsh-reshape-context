/**
 * Shared live controls for every reshape-context engine instance.
 *
 * A Web/Desktop profile can mount the engine both at the host level and inside
 * each built-in agent preset. Only the host-level row is editable through the
 * DSH settings form. Its engine therefore provides this small read-only view
 * so all other instances follow the same on/off switch and parameters.
 */

import {
  normalizeCompressionMode,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_REPAIR_ATTEMPTS,
  DEFAULT_MAX_STAGED_CALLS,
  DEFAULT_TIMEOUT_MS,
  readConfigValue,
  type CompressionMode,
  type ReshapeContextConfig,
} from './config.ts'
import {
  DEFAULT_COMPRESSION_LEVEL,
  DEFAULT_SUMMARY_BUDGET_MODE,
  type CompressionLevel,
  type SummaryBudgetMode,
} from './summary-policy.ts'

/** Service name used for the shared live controls. */
export const RESHAPE_CONTROL_SERVICE = 'reshapeContextControl'

export interface ReshapeContextControlSnapshot {
  readonly mode: CompressionMode
  /** True only in auto mode. Kept as a compatibility projection for older callers. */
  readonly enabled: boolean
  readonly maxOutputTokens: number
  readonly summaryBudgetMode: SummaryBudgetMode
  readonly compressionLevel: CompressionLevel
  /** Bounded additive guidance for each generation prompt layer. */
  readonly structuredPromptExtra: string
  readonly repairPromptExtra: string
  readonly fallbackPromptExtra: string
  readonly maxRepairAttempts: number
  readonly timeoutMs: number
  /** Auxiliary extraction/merge call cap; the final checkpoint call is not counted. */
  readonly maxStagedCalls: number
  /** Explicit auxiliary summary route; every engine instance must use the host's chosen route. */
  readonly summarizationProvider: string
  readonly summarizationModel: string
}

/** Read-only service face consumed by other engine instances. */
export interface ReshapeContextControlView {
  snapshot(): ReshapeContextControlSnapshot
}

/** Read the current values of a (possibly volatile) reshape configuration. */
export function snapshotFromConfig(config: ReshapeContextConfig): ReshapeContextControlSnapshot {
  const rawEnabled = readConfigValue(config.enabled, true)
  const mode = normalizeCompressionMode(readConfigValue(config.mode, undefined), rawEnabled)
  return {
    mode,
    enabled: mode === 'auto',
    maxOutputTokens: readConfigValue(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS),
    summaryBudgetMode: readConfigValue(config.summaryBudgetMode, DEFAULT_SUMMARY_BUDGET_MODE),
    compressionLevel: readConfigValue(config.compressionLevel, DEFAULT_COMPRESSION_LEVEL),
    structuredPromptExtra: readConfigValue(config.structuredPromptExtra, ''),
    repairPromptExtra: readConfigValue(config.repairPromptExtra, ''),
    fallbackPromptExtra: readConfigValue(config.fallbackPromptExtra, ''),
    maxRepairAttempts: readConfigValue(config.maxRepairAttempts, DEFAULT_MAX_REPAIR_ATTEMPTS),
    timeoutMs: readConfigValue(config.timeoutMs, DEFAULT_TIMEOUT_MS),
    maxStagedCalls: readConfigValue(config.maxStagedCalls, DEFAULT_MAX_STAGED_CALLS),
    summarizationProvider: config.summarizationProvider ?? '',
    summarizationModel: config.summarizationModel ?? '',
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Live controls provided by the first active reshape-context engine instance. */
    reshapeContextControl: ReshapeContextControlView
  }
}
