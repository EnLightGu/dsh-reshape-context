import type { Context } from '@deepseek-ai/cordis'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import { appendFileSync } from 'node:fs'

export type CallStage = 'extract' | 'merge' | 'summary' | 'repair'
export type UsageObserver = (stage: CallStage, usage?: TokenUsage) => void

function valid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

// DSH input excludes both cache buckets. Reasoning is not an extra charge
// to sum on top of output. Do not expose arbitrary provider extensions.
function counters(usage?: TokenUsage) {
  if (!usage) return {}
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens } = usage
  if (!valid(inputTokens) || !valid(outputTokens)) return {}
  return {
    inputTokens, outputTokens,
    ...(valid(cacheReadTokens) ? { cacheReadTokens } : {}),
    ...(valid(cacheWriteTokens) ? { cacheWriteTokens } : {}),
    ...(valid(totalTokens) ? { totalTokens } : {}),
  }
}

export function costRecorder(ctx: Context, attemptId: string) {
  let index = 0
  function emit(fields: Record<string, string | number>) {
    const record = { event: 'reply-cost-v1', attemptId, ...fields }
    try { ctx.logger.info('reshape-cost ' + JSON.stringify(record)) } catch { /* optional */ }
    const path = process.env.DSH_RESHAPE_COST_FILE
    if (path) {
      try { appendFileSync(path, JSON.stringify(record) + '\n', 'utf8') } catch { /* optional */ }
    }
  }
  return {
    call(stage: CallStage, usage?: TokenUsage) {
      emit({ stage, index: ++index, ...counters(usage) })
    },
    committed(before: number, after: number) {
      if (valid(before) && valid(after) && before > after) {
        emit({ stage: 'committed', before, after })
      }
    },
  }
}
