// Accept a local DSH_RESHAPE_TRACE_FILE. Output is aggregate counters only.
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

const count = value => Number.isSafeInteger(value) && value >= 0
export async function costReport(lines) {
  const seen = new Set()
  const stages = { extract: 0, merge: 0, summary: 0, repair: 0 }
  const usage = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
  let calls = 0, missingUsage = 0, commits = 0, before = 0, after = 0
  let reportedTotals = 0, reportedTotalCalls = 0, malformed = 0
  for await (const line of lines) {
    if (!line.trim()) continue
    let r
    try { r = JSON.parse(line) } catch { malformed++; continue }
    if (r?.event !== 'reply-cost-v1') continue
    if (typeof r.attemptId !== 'string' || !r.attemptId) { malformed++; continue }
    const committed = r.stage === 'committed'
    if (committed ? (!count(r.before) || !count(r.after) || r.before <= r.after)
      : (!Object.hasOwn(stages, r.stage) || !count(r.index) || !r.index)) {
      malformed++
      continue
    }
    const key = r.attemptId + '/' + (committed ? 'commit' : r.index)
    if (seen.has(key)) continue
    seen.add(key)
    if (committed) {
      commits++
      before += r.before
      after += r.after
      continue
    }
    calls++
    stages[r.stage]++
    if (!count(r.inputTokens) || !count(r.outputTokens)) { missingUsage++; continue }
    for (const field of Object.keys(usage)) if (count(r[field])) usage[field] += r[field]
    if (count(r.totalTokens)) {
      reportedTotalCalls++
      reportedTotals += r.totalTokens
    }
  }
  return {
    calls, stages, missingUsage, knownUsage: calls > missingUsage ? usage : null,
    reportedTotalCalls, reportedTotals: reportedTotalCalls ? reportedTotals : null,
    commits, estimatedBefore: before, estimatedAfter: after, estimatedSaved: before - after,
    reductionPercent: before ? Math.round((before - after) * 10000 / before) / 100 : null,
    malformed,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/cost-report.mjs <trace.ndjson>')
  const lines = createInterface({ input: createReadStream(process.argv[2]), crlfDelay: Infinity })
  console.log(JSON.stringify(await costReport(lines), null, 2))
}
