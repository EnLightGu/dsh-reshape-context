/**
 * User-facing configuration for the per-turn reshape compaction engine.
 *
 * The keys are intentionally flat: profile patches are YAML and the common
 * case should need only `summarizationProvider` / `summarizationModel` when
 * inheriting the conversation route is not desired.
 */

import z from '@deepseek-ai/schemastery'
import type { Volatile } from '@deepseek-ai/cordis'
import {
  COMPRESSION_LEVELS,
  DEFAULT_COMPRESSION_LEVEL,
  DEFAULT_SUMMARY_BUDGET_MODE,
  SUMMARY_BUDGET_MODES,
  type CompressionLevel,
  type SummaryBudgetMode,
} from './summary-policy.ts'
import {
  PROMPT_DIRECTIVE_MAX_CHARS,
  validatePromptDirective,
} from './prompt-overrides.ts'

export {
  COMPRESSION_LEVELS,
  DEFAULT_COMPRESSION_LEVEL,
  DEFAULT_SUMMARY_BUDGET_MODE,
  SUMMARY_BUDGET_MODES,
} from './summary-policy.ts'
export type { CompressionLevel, SummaryBudgetMode } from './summary-policy.ts'

/**
 * Reasoning models spend part of the output allowance before their visible
 * checkpoint JSON. The old 1600-token default ran out on a real 89-step,
 * ~164k-token coding turn; allow the full schema range by default while the
 * checkpoint validator still bounds every accepted field.
 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 8192
export const DEFAULT_MAX_REPAIR_ATTEMPTS = 1
export const DEFAULT_TIMEOUT_MS = 60_000
/**
 * Hard upper bound on extraction/merge calls made while fitting one attempt
 * through a small routed context window. The final checkpoint call and its
 * optional one repair call are outside this auxiliary budget.
 */
export const DEFAULT_MAX_STAGED_CALLS = 16
export const MIN_STAGED_CALLS = 1
export const MAX_STAGED_CALLS = 64
export const DEFAULT_COMPRESSION_MODE = 'auto' as const
export const COMPRESSION_MODES = ['auto', 'manual', 'preview'] as const
/** How user-initiated reshaping behaves: automatic, manual-apply, or read-only preview. */
export type CompressionMode = typeof COMPRESSION_MODES[number]

/**
 * `mode` is authoritative when present. Older profiles that only know the
 * boolean `enabled` migrate naturally: on means auto, off means manual.
 */
export function normalizeCompressionMode(mode: unknown, enabled: boolean): CompressionMode {
  if (mode === undefined || mode === null) return enabled ? 'auto' : 'manual'
  if (typeof mode !== 'string' || !(COMPRESSION_MODES as readonly string[]).includes(mode)) {
    throw new RangeError(`reshape-context: mode must be one of ${COMPRESSION_MODES.join(', ')}`)
  }
  return mode as CompressionMode
}

/** A configuration value that may arrive as a live Cordis Volatile reference. */
export type VolatileValue<T> = T | Volatile<T>

export interface ReshapeContextConfig {
  /** Running mode. Volatile so the control page can switch it live. */
  mode?: VolatileValue<CompressionMode>
  /** Legacy automatic-compaction flag; used to derive the mode when `mode` is absent. */
  enabled?: VolatileValue<boolean>
  /**
   * Hard ceiling for one summary call. In fixed mode this exact value is sent;
   * in auto mode the per-input plan chooses a value no larger than this.
   */
  maxOutputTokens?: VolatileValue<number>
  /** Auto chooses a per-input budget from the original turn size; fixed uses maxOutputTokens verbatim. */
  summaryBudgetMode?: VolatileValue<SummaryBudgetMode>
  /** Soft detail/length target: light, balanced or deep. Never changes the hard cap or validation schema. */
  compressionLevel?: VolatileValue<CompressionLevel>
  /**
   * Additive, user-authored prompt optimization guidance for the structured
   * checkpoint, its one repair attempt and the plain-text fallback. Empty
   * values leave the built-in prompts byte-for-byte unchanged. The hard
   * schema and evidence rules are never replaceable through these fields.
   */
  structuredPromptExtra?: VolatileValue<string>
  repairPromptExtra?: VolatileValue<string>
  fallbackPromptExtra?: VolatileValue<string>
  /** Number of output-repair calls after an invalid first answer. P1 allows at most one. */
  maxRepairAttempts?: VolatileValue<number>
  /** Total wall-clock budget for one automatic turn-end attempt. */
  timeoutMs?: VolatileValue<number>
  /**
   * Hard cap on auxiliary extraction/merge calls across one summary attempt.
   * Only a small-context staged attempt consumes it. Reaching it fails safely;
   * the final structured call and its optional repair are not auxiliary calls.
   */
  maxStagedCalls?: VolatileValue<number>
  /**
   * Explicit auxiliary route, set as a pair. Leave both empty for the default:
   * a registered first-party DSH cloud route (deepseek-official/account).
   * Setting a local route such as strata-local is an intentional opt-in
   * experiment; local models are never selected implicitly in normal DSH.
   */
  summarizationProvider?: string
  summarizationModel?: string
  /**
   * Legacy Basic automatic-compaction flag. It must stay false: this plugin
   * has exactly one automatic trigger (turn-stopping answer compression), and
   * Basic's whole-history automatic path is never enabled.
   */
  auto?: boolean
}

export interface ResolvedReshapeContextConfig {
  readonly mode: CompressionMode
  readonly enabled: boolean
  readonly maxOutputTokens: number
  readonly summaryBudgetMode: SummaryBudgetMode
  readonly compressionLevel: CompressionLevel
  /** Additive prompt guidance; empty means the built-in baseline is unchanged. */
  readonly structuredPromptExtra: string
  readonly repairPromptExtra: string
  readonly fallbackPromptExtra: string
  readonly maxRepairAttempts: number
  readonly timeoutMs: number
  readonly maxStagedCalls: number
  readonly summarizationProvider: string
  readonly summarizationModel: string
}

function promptDirectiveFormSchema() {
  return z.string().max(PROMPT_DIRECTIVE_MAX_CHARS).default('').volatile()
}

/**
 * Runtime validation normalizes before applying the length limit. DSH's
 * `volatileForm()` serializes each volatile child itself to build the browser
 * schema, so the compatibility method must live on each child as well as on
 * the exported root Config.
 */
function promptDirectiveConfigSchema() {
  const schema = z.transform(z.string(), validatePromptDirective).default('').volatile()
  const form = promptDirectiveFormSchema()
  schema.toJSON = form.toJSON.bind(form) as typeof schema.toJSON
  return schema
}

export const Config = z.object({
  mode: z.union(COMPRESSION_MODES).volatile(),
  enabled: z.boolean().default(true).volatile(),
  maxOutputTokens: z.number().step(1).min(256).max(8192).default(DEFAULT_MAX_OUTPUT_TOKENS).volatile(),
  summaryBudgetMode: z.union(['auto', 'fixed']).default(DEFAULT_SUMMARY_BUDGET_MODE).volatile(),
  compressionLevel: z.union(['light', 'balanced', 'deep']).default(DEFAULT_COMPRESSION_LEVEL).volatile(),
  // Validate the canonical value (CRLF -> LF, trim, then the 4000 UTF-16
  // limit) in the schema as well as in resolveConfig. A raw trailing newline
  // must not make the host reject a value that the shared canonicalizer and
  // resolveConfig both accept. Keeping this as a transform also means the
  // Volatile snapshot read by the prompt manager is already canonical.
  structuredPromptExtra: promptDirectiveConfigSchema(),
  repairPromptExtra: promptDirectiveConfigSchema(),
  fallbackPromptExtra: promptDirectiveConfigSchema(),
  maxRepairAttempts: z.number().step(1).min(0).max(1).default(DEFAULT_MAX_REPAIR_ATTEMPTS).volatile(),
  timeoutMs: z.number().step(1).min(1000).max(600_000).default(DEFAULT_TIMEOUT_MS).volatile(),
  maxStagedCalls: z.number().step(1).min(MIN_STAGED_CALLS).max(MAX_STAGED_CALLS).default(DEFAULT_MAX_STAGED_CALLS).volatile(),
  summarizationProvider: z.string(),
  summarizationModel: z.string(),
  auto: z.boolean(),
})

/**
 * DSH builds its settings form from volatile children and serializes the
 * resulting form again. The client schema codec knows built-in string
 * constraints, but not resolver-only `transform` nodes, so both layers need a
 * plain transport shape. Runtime Config validation still uses the transform
 * and canonical value above. The browser normalizes a directive before sending
 * it, so the form and Host apply the same 4000-character limit.
 */
const ConfigSettingsForm = z.object({
  mode: z.union(COMPRESSION_MODES).volatile(),
  enabled: z.boolean().default(true).volatile(),
  maxOutputTokens: z.number().step(1).min(256).max(8192).default(DEFAULT_MAX_OUTPUT_TOKENS).volatile(),
  summaryBudgetMode: z.union(['auto', 'fixed']).default(DEFAULT_SUMMARY_BUDGET_MODE).volatile(),
  compressionLevel: z.union(['light', 'balanced', 'deep']).default(DEFAULT_COMPRESSION_LEVEL).volatile(),
  structuredPromptExtra: promptDirectiveFormSchema(),
  repairPromptExtra: promptDirectiveFormSchema(),
  fallbackPromptExtra: promptDirectiveFormSchema(),
  maxRepairAttempts: z.number().step(1).min(0).max(1).default(DEFAULT_MAX_REPAIR_ATTEMPTS).volatile(),
  timeoutMs: z.number().step(1).min(1000).max(600_000).default(DEFAULT_TIMEOUT_MS).volatile(),
  maxStagedCalls: z.number().step(1).min(MIN_STAGED_CALLS).max(MAX_STAGED_CALLS).default(DEFAULT_MAX_STAGED_CALLS).volatile(),
  summarizationProvider: z.string(),
  summarizationModel: z.string(),
  auto: z.boolean(),
})

// Keep this as an enumerable own method: DSH's loader may clone the class's
// static Config schema (spreading only enumerable properties). An inherited
// prototype method would be lost on that clone and silently restore the
// unserializable transform descriptor in the settings response.
Config.toJSON = ConfigSettingsForm.toJSON.bind(ConfigSettingsForm) as typeof Config.toJSON

/**
 * Read a plain configuration value or a live Volatile reference. Direct
 * constructors (and tests) pass plain values; Cordis passes Volatile refs for
 * the fields declared `.volatile()` in {@link Config}.
 */
export function readConfigValue<T>(value: VolatileValue<T> | undefined, fallback: T): T {
  if (value === undefined) return fallback
  if (typeof value === 'object' && value !== null
    && typeof (value as Volatile<T>).get === 'function') {
    const current = (value as Volatile<T>).get()
    return current === undefined ? fallback : current as T
  }
  return value as T
}

function boundedInteger(
  name: string,
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`reshape-context: ${name} must be an integer in [${minimum}, ${maximum}]`)
  }
  return value
}

function allowedChoice<T extends string>(
  name: string,
  value: T,
  allowed: readonly T[],
  fallback: T,
): T {
  if (value === undefined) return fallback
  if (!allowed.includes(value)) {
    throw new RangeError(`reshape-context: ${name} must be one of ${allowed.join(', ')}`)
  }
  return value
}

/**
 * Apply defaults and reject configurations that would silently change the
 * per-turn contract. The schema normally catches these first; this function
 * is also the validation used by direct constructors and tests.
 */
export function resolveConfig(config: ReshapeContextConfig = {}): ResolvedReshapeContextConfig {
  const provider = config.summarizationProvider ?? ''
  const model = config.summarizationModel ?? ''
  if (typeof provider !== 'string' || typeof model !== 'string') {
    throw new TypeError('reshape-context: summarizationProvider and summarizationModel must be strings')
  }
  if ((provider.length === 0) !== (model.length === 0)) {
    throw new Error('reshape-context: summarizationProvider and summarizationModel must be set together')
  }
  if (config.auto === true) {
    throw new Error(
      'reshape-context: inherited Basic auto must stay false; only the turn-stopping answer-compression path may run automatically',
    )
  }
  const rawEnabled = readConfigValue(config.enabled, true)
  if (typeof rawEnabled !== 'boolean') {
    throw new TypeError('reshape-context: enabled must be a boolean')
  }
  const rawMode = readConfigValue(config.mode, undefined)
  const mode = normalizeCompressionMode(rawMode, rawEnabled)
  const enabled = mode === 'auto'
  const summaryBudgetMode = allowedChoice(
    'summaryBudgetMode',
    readConfigValue(config.summaryBudgetMode, DEFAULT_SUMMARY_BUDGET_MODE),
    SUMMARY_BUDGET_MODES,
    DEFAULT_SUMMARY_BUDGET_MODE,
  )
  const compressionLevel = allowedChoice(
    'compressionLevel',
    readConfigValue(config.compressionLevel, DEFAULT_COMPRESSION_LEVEL),
    COMPRESSION_LEVELS,
    DEFAULT_COMPRESSION_LEVEL,
  )
  const structuredPromptExtra = validatePromptDirective(
    readConfigValue(config.structuredPromptExtra, ''),
  )
  const repairPromptExtra = validatePromptDirective(
    readConfigValue(config.repairPromptExtra, ''),
  )
  const fallbackPromptExtra = validatePromptDirective(
    readConfigValue(config.fallbackPromptExtra, ''),
  )
  return {
    mode,
    enabled,
    summaryBudgetMode,
    compressionLevel,
    structuredPromptExtra,
    repairPromptExtra,
    fallbackPromptExtra,
    maxOutputTokens: boundedInteger(
      'maxOutputTokens',
      readConfigValue(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS),
      DEFAULT_MAX_OUTPUT_TOKENS,
      256,
      8192,
    ),
    maxRepairAttempts: boundedInteger(
      'maxRepairAttempts',
      readConfigValue(config.maxRepairAttempts, DEFAULT_MAX_REPAIR_ATTEMPTS),
      DEFAULT_MAX_REPAIR_ATTEMPTS,
      0,
      1,
    ),
    timeoutMs: boundedInteger(
      'timeoutMs',
      readConfigValue(config.timeoutMs, DEFAULT_TIMEOUT_MS),
      DEFAULT_TIMEOUT_MS,
      1000,
      600_000,
    ),
    maxStagedCalls: boundedInteger(
      'maxStagedCalls',
      readConfigValue(config.maxStagedCalls, DEFAULT_MAX_STAGED_CALLS),
      DEFAULT_MAX_STAGED_CALLS,
      MIN_STAGED_CALLS,
      MAX_STAGED_CALLS,
    ),
    summarizationProvider: provider,
    summarizationModel: model,
  }
}
