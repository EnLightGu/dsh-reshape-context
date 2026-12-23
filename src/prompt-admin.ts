/**
 * Read-only catalog of the three prompt layers used by the single active
 * answer-summary pipeline and their bounded user optimization directives.
 * `fallback` is a historical field/layer name retained for config and wire
 * compatibility; it now governs the staged extraction/merge notes prompts.
 */

import {
  REPLY_STAGE_EXTRACTION_PROMPT,
  REPLY_SUMMARY_PROMPT,
  buildReplySummaryRepairPrompt,
} from './reply-checkpoint.ts'
import {
  PROMPT_DIRECTIVE_FIELDS,
  PROMPT_DIRECTIVE_MAX_CHARS,
  PROMPT_LAYERS,
  normalizePromptDirective,
  validatePromptDirective,
  withPromptDirective,
  type PromptDirectiveField,
  type PromptLayerId,
} from './prompt-overrides.ts'

export const PROMPT_CATALOG_SCHEMA = 'reshape-context.prompt-catalog.v1'
export const PROMPT_REPAIR_TEMPLATE_RAW_OUTPUT = '<原输出占位符>'

export interface PromptDirectiveConfig {
  structuredPromptExtra?: string
  repairPromptExtra?: string
  fallbackPromptExtra?: string
}

export interface PromptCatalogLayer {
  readonly id: PromptLayerId
  readonly field: PromptDirectiveField
  readonly baseline: string
  readonly directive: string
  readonly effective: string
  readonly baselineChars: number
  readonly directiveChars: number
  readonly effectiveChars: number
  readonly custom: boolean
}

export interface PromptCatalog {
  readonly schema: typeof PROMPT_CATALOG_SCHEMA
  readonly version: 1
  readonly directiveMaxChars: typeof PROMPT_DIRECTIVE_MAX_CHARS
  readonly layers: readonly PromptCatalogLayer[]
}

/**
 * The repair baseline is a stable template (no failing output or real issue
 * escaped from a session). Runtime replaces these placeholders with the
 * validated first answer and actual issues.
 */
export const PROMPT_BASELINES: Readonly<Record<PromptLayerId, string>> = Object.freeze({
  structured: REPLY_SUMMARY_PROMPT,
  repair: buildReplySummaryRepairPrompt(PROMPT_REPAIR_TEMPLATE_RAW_OUTPUT, []),
  fallback: REPLY_STAGE_EXTRACTION_PROMPT,
})

export function promptDirectiveFromConfig(
  config: Partial<PromptDirectiveConfig>,
  layer: PromptLayerId,
): string {
  const value = config[PROMPT_DIRECTIVE_FIELDS[layer]]
  return normalizePromptDirective(typeof value === 'string' ? value : '')
}

export function buildPromptCatalog(config: Partial<PromptDirectiveConfig> = {}): PromptCatalog {
  return {
    schema: PROMPT_CATALOG_SCHEMA,
    version: 1,
    directiveMaxChars: PROMPT_DIRECTIVE_MAX_CHARS,
    layers: PROMPT_LAYERS.map(layer => {
      const baseline = PROMPT_BASELINES[layer]
      const field = PROMPT_DIRECTIVE_FIELDS[layer]
      const directive = validatePromptDirective(config[field])
      return {
        id: layer,
        field,
        baseline,
        directive,
        effective: withPromptDirective(layer, baseline, directive),
        baselineChars: baseline.length,
        directiveChars: directive.length,
        effectiveChars: withPromptDirective(layer, baseline, directive).length,
        custom: directive.length > 0,
      }
    }),
  }
}

export { PROMPT_DIRECTIVE_MAX_CHARS }
export type { PromptDirectiveField, PromptLayerId }
