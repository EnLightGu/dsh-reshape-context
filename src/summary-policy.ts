/**
 * Per-call summary budget and detail policy.
 *
 * This module is deliberately pure: it never calls a provider or reads a
 * session. The caller supplies the current-turn source size and the live
 * resolved configuration. Keeping the policy here makes every boundary
 * reproducible in tests and lets the structured, repair and text-fallback
 * paths share one decision for the same input.
 */

export const SUMMARY_BUDGET_MODES = ['auto', 'fixed'] as const
export type SummaryBudgetMode = (typeof SUMMARY_BUDGET_MODES)[number]

export const COMPRESSION_LEVELS = ['light', 'balanced', 'deep'] as const
export type CompressionLevel = (typeof COMPRESSION_LEVELS)[number]

/**
 * Automatic mode never goes below this completion allowance, even for a tiny
 * turn. The allowance covers reasoning plus the strict JSON checkpoint, not
 * just visible summary characters. The user's configured output value remains
 * a hard ceiling, including when it is deliberately lower than this floor.
 */
export const ADAPTIVE_OUTPUT_FLOOR_TOKENS = 3072

/**
 * One source token funds at most one quarter of a token of automatic call
 * allowance. The default 8192 ceiling is reached at a 32K-token source; the
 * real 89-step (~164K-token) turn that motivated the raised fixed default
 * therefore keeps the full original ceiling. Smaller turns need less room.
 */
export const ADAPTIVE_SOURCE_TOKENS_PER_OUTPUT_TOKEN = 4

export const DEFAULT_SUMMARY_BUDGET_MODE: SummaryBudgetMode = 'auto'
export const DEFAULT_COMPRESSION_LEVEL: CompressionLevel = 'balanced'

interface CompressionProfile {
  /** Soft target for the final, rendered checkpoint relative to source size. */
  readonly targetRatio: number
  /** Smallest target worth asking for; the model still decides the final size. */
  readonly minTargetTokens: number
  /** Practical ceiling for a prompt target; schema limits remain authoritative. */
  readonly maxTargetTokens: number
  readonly label: string
}

/**
 * Levels change only the requested detail/length, never the hard completion
 * cap. A shorter target must not make a request easier to truncate. The
 * targets are soft guidance; the strict active summary schema still decides
 * what can be accepted, and DSH still requires the final summary to shrink
 * the selected span (including framing).
 */
export const COMPRESSION_PROFILES: Readonly<Record<CompressionLevel, CompressionProfile>> = {
  light: { targetRatio: 0.25, minTargetTokens: 120, maxTargetTokens: 2048, label: '轻度（保留细节）' },
  balanced: { targetRatio: 0.15, minTargetTokens: 96, maxTargetTokens: 1536, label: '均衡' },
  deep: { targetRatio: 0.08, minTargetTokens: 64, maxTargetTokens: 768, label: '极简（更强压缩）' },
}

export interface SummaryPolicyConfig {
  readonly summaryBudgetMode: SummaryBudgetMode
  readonly compressionLevel: CompressionLevel
  /** User-configured ceiling. In fixed mode it is used verbatim. */
  readonly maxOutputTokens: number
}

export interface SummaryBudgetPlan {
  readonly budgetMode: SummaryBudgetMode
  readonly compressionLevel: CompressionLevel
  readonly configuredMaxOutputTokens: number
  /** Estimated non-system tokens in the exact summarization input. */
  readonly sourceTokens: number
  /**
   * Planned maxTokens ceiling for every call from this plan. A failed route
   * lookup can be reported before any provider call was made; observers are
   * notified only after the route is known, immediately before the first call.
   */
  readonly effectiveMaxOutputTokens: number
  /** Soft target for rendered checkpoint length, or source-bound for tiny turns. */
  readonly targetTokens: number
}

function normalizedSourceTokens(sourceTokens: number): number {
  if (!Number.isFinite(sourceTokens) || sourceTokens <= 0) return 0
  return Math.ceil(sourceTokens)
}

/**
 * Decide the hard output cap and the soft size target for one input.
 *
 * Auto mode: `min(configuredCeiling, max(3072, ceil(sourceTokens / 4)))`.
 * Fixed mode: the configured value, unchanged. The configured value is always
 * a ceiling in auto mode as well, so a user who chose a smaller value never
 * receives a larger request than they configured.
 */
export function planSummaryBudget(
  sourceTokensInput: number,
  config: SummaryPolicyConfig,
): SummaryBudgetPlan {
  if (!SUMMARY_BUDGET_MODES.includes(config.summaryBudgetMode)) {
    throw new RangeError(`reshape-context: invalid summaryBudgetMode: ${String(config.summaryBudgetMode)}`)
  }
  if (!COMPRESSION_LEVELS.includes(config.compressionLevel)) {
    throw new RangeError(`reshape-context: invalid compressionLevel: ${String(config.compressionLevel)}`)
  }
  const configured = config.maxOutputTokens
  if (!Number.isSafeInteger(configured) || configured < 1) {
    throw new RangeError('reshape-context: maxOutputTokens must be a positive integer for budget planning')
  }
  const sourceTokens = normalizedSourceTokens(sourceTokensInput)
  const adaptive = Math.max(
    ADAPTIVE_OUTPUT_FLOOR_TOKENS,
    Math.ceil(sourceTokens / ADAPTIVE_SOURCE_TOKENS_PER_OUTPUT_TOKEN),
  )
  const effectiveMaxOutputTokens = config.summaryBudgetMode === 'auto'
    ? Math.min(configured, adaptive)
    : configured

  const profile = COMPRESSION_PROFILES[config.compressionLevel]
  const boundedTarget = Math.min(
    profile.maxTargetTokens,
    Math.max(profile.minTargetTokens, Math.round(sourceTokens * profile.targetRatio)),
  )
  // Do not ask a tiny original to expand: a soft target stays below its own
  // source, and can never exceed what the hard completion budget permits.
  const belowSource = Math.max(1, Math.floor(sourceTokens * 0.6))
  const targetTokens = Math.min(boundedTarget, belowSource, effectiveMaxOutputTokens)

  return {
    budgetMode: config.summaryBudgetMode,
    compressionLevel: config.compressionLevel,
    configuredMaxOutputTokens: configured,
    sourceTokens,
    effectiveMaxOutputTokens,
    targetTokens,
  }
}

/**
 * Prompt-side detail guidance. The numeric target is deliberately described
 * as a soft target: the model may need more room to preserve a blocker or an
 * exact error under the unchanged schema, and output is never silently cut.
 */
export function buildCompressionGuidance(plan: SummaryBudgetPlan): string {
  const profile = COMPRESSION_PROFILES[plan.compressionLevel]
  const levelRules: Record<CompressionLevel, string> = {
    light:
      '优先保留具体变更理由、有依据的事实及验证命令的关键信息，数组可在上限内适度展开；仍不要粘贴原文、代码或日志。',
    balanced:
      '只保留接续工作必需的决定、事实、验证与下一步；省略重复叙述和次要寒暄。',
    deep:
      '用最短措辞保留目标、结论性事实、精确路径/符号/命令、错误关键行与下一步；不得为了短而遗漏阻塞、安全约束或未决问题。',
  }
  return [
    '【本次摘要规模（软目标）】',
    `系统估算本轮待压缩原文约 ${plan.sourceTokens} tokens；压缩档位：${profile.label}。`,
    `请让最终渲染后的检查点尽量不超过约 ${plan.targetTokens} tokens（约原文的 ${Math.round(profile.targetRatio * 100)}%；小原文或已接近硬上限时以较小者为准）。这是详略指引，不是新增的格式字段，也不是可以省略必填字段的理由。`,
    levelRules[plan.compressionLevel],
    '上面的规模指引只决定详略；字段表、证据规则、长度/数量硬上限和严格 JSON 校验全部保持有效。不要输出任何关于本指引或 token 估算的解释。',
  ].join('\n')
}
