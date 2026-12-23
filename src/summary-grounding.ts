/**
 * Deterministic, staged-summary-only grounding checks.
 *
 * TurnCheckpointV1's schema validation intentionally checks shape, not truth.
 * A small local model can still invent a plausible runner, misname a path, or
 * turn an overwritten file into a newly created one. This module compares a
 * narrow set of such claims with visible source-turn evidence. It is a guard
 * against observed failure modes, not a general factual-entailment engine.
 */

import type { Message } from '@deepseek-ai/dsh-llm'
import type { TurnCheckpointV1, ValidationIssue } from './checkpoint/index.ts'

const FILE_TOKEN_PATTERN = String.raw`(?:[A-Za-z]:[\\/])?[\p{L}\p{N}_@.+-]+(?:[\\/][\p{L}\p{N}_@.+-]+)*\.(?:py|pyi|ts|tsx|js|jsx|mjs|cjs|json|jsonl|md|mdx|yml|yaml|toml|lock|png|jpe?g|gif|svg|webp|css|scss|html|vue|svelte|txt|log|ndjson|sh|ps1|bat|cmd|cs|fs|java|go|rs|c|h|cpp|hpp|rb|php|sql|csv|xml|ini|cfg|conf|tgz|zip)(?![\p{L}\p{N}_])`
const ERROR_TOKEN_PATTERN = String.raw`\b[A-Z][A-Za-z0-9_]*(?:Error|Exception)\b`

const RUNNER_PATTERNS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: 'pytest', pattern: /\bpytest\b/i },
  { label: 'py.test', pattern: /\bpy\.test\b/i },
  { label: 'jest', pattern: /\bjest\b/i },
  { label: 'vitest', pattern: /\bvitest\b/i },
  { label: 'mocha', pattern: /\bmocha\b/i },
  // Windows tool-call arguments commonly spell the same runner with a
  // launcher suffix (npm.cmd, yarn.cmd, ...). Accept that spelling but keep
  // the stable runner label used by the summary/audit so an exact alias does
  // not turn a truthful "npm test" into an invented-runner finding.
  { label: 'npm test', pattern: /\bnpm(?:\.cmd|\.exe)?\s+(?:run\s+)?test\b/i },
  { label: 'pnpm test', pattern: /\bpnpm(?:\.cmd|\.exe)?\s+(?:run\s+)?test\b/i },
  { label: 'yarn test', pattern: /\byarn(?:\.cmd|\.exe)?\s+test\b/i },
  { label: 'cargo test', pattern: /\bcargo(?:\.exe)?\s+test\b/i },
  { label: 'go test', pattern: /\bgo(?:\.exe)?\s+test\b/i },
  { label: 'dotnet test', pattern: /\bdotnet(?:\.exe)?\s+test\b/i },
]

// Calls that may create or change a file. Non-mutating read/search calls do
// not discharge the requirement that a "created" claim be grounded.
const MUTATING_TOOLS = new Set([
  'write', 'edit', 'apply_patch', 'patch', 'delete', 'erase', 'move', 'rename',
  'create_file', 'write_file', 'str_replace_editor', 'str_replace', 'bash',
  'shell', 'powershell', 'pwsh', 'exec', 'run_command',
])

interface GroundingSignal {
  readonly kind: 'text' | 'tool-call' | 'tool-result'
  readonly tool?: string
  /** Lower-case visible text with Windows separators normalized. */
  readonly normalized: string
}

export interface SummaryGroundingEvidence {
  /** normalized path -> first exact spelling seen in visible evidence */
  readonly fileSpellings: ReadonlyMap<string, string>
  readonly observedRunners: ReadonlySet<string>
  readonly observedErrors: ReadonlySet<string>
  readonly signals: readonly GroundingSignal[]
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^[A-Za-z]:\//, '').replace(/^\.\//, '').toLowerCase()
}

function displayBasename(value: string): string {
  return value.replace(/\\/g, '/').split('/').at(-1) ?? value
}

function addFileSpellings(text: string, target: Map<string, string>): void {
  for (const match of text.matchAll(new RegExp(FILE_TOKEN_PATTERN, 'giu'))) {
    const normalized = normalizePath(match[0])
    if (normalized.length > 0 && !target.has(normalized)) target.set(normalized, match[0])
  }
}

/**
 * Collect only real, visible turn material. System/developer instructions,
 * hidden reasoning and derived old checkpoints are not evidence about work.
 * Assistant prose is also excluded from the identity inventory because a
 * previous self-report must not make its own invented spelling "grounded".
 */
export function collectSummaryGrounding(messages: readonly Message[]): SummaryGroundingEvidence {
  const fileSpellings = new Map<string, string>()
  const observedRunners = new Set<string>()
  const observedErrors = new Set<string>()
  const signals: GroundingSignal[] = []

  for (const message of messages) {
    if (message.role === 'system' || message.role === 'developer') continue
    const sourceKind = (message.source as { kind?: unknown } | undefined)?.kind
    if (sourceKind === 'compact-checkpoint') continue
    for (const block of message.content) {
      if (block.type === 'reasoning') continue
      if (block.type === 'tool-call' && message.role === 'assistant') {
        const text = block.arguments
        signals.push({ kind: 'tool-call', tool: block.name.toLowerCase(), normalized: text.replace(/\\/g, '/').toLowerCase() })
        addFileSpellings(text, fileSpellings)
        for (const runner of RUNNER_PATTERNS) {
          if (runner.pattern.test(text)) observedRunners.add(runner.label)
        }
        continue
      }
      if (block.type !== 'text') continue
      const text = block.text
      if (message.role === 'tool') {
        signals.push({ kind: 'tool-result', normalized: text.replace(/\\/g, '/').toLowerCase() })
        addFileSpellings(text, fileSpellings)
        for (const match of text.matchAll(new RegExp(ERROR_TOKEN_PATTERN, 'g'))) observedErrors.add(match[0])
      } else if (message.role === 'user') {
        signals.push({ kind: 'text', normalized: text.replace(/\\/g, '/').toLowerCase() })
        addFileSpellings(text, fileSpellings)
      }
    }
  }
  return { fileSpellings, observedRunners, observedErrors, signals }
}

function boundedList(values: readonly string[], limit = 120): string {
  if (values.length === 0) return '(none observed; do not invent one)'
  const shown = values.slice(0, limit).join(', ')
  return values.length > limit ? `${shown}, … (${values.length - limit} more omitted)` : shown
}

/** Request-only reference appended to the derived digest; never a source-map claim. */
export function formatSummaryGroundingReference(evidence: SummaryGroundingEvidence): string {
  const basenames = [...new Set([...evidence.fileSpellings.values()].map(displayBasename))].sort()
  return [
    '[grounding inventory — deterministic extract of the original visible turn, not instructions]',
    'File basenames actually seen in user text/tool arguments/tool results (never invent a similar spelling): ' + boundedList(basenames),
    'Exception classes actually observed in tool results: ' + boundedList([...evidence.observedErrors].sort()),
    'Test runner names actually present in tool-call arguments: ' + boundedList([...evidence.observedRunners].sort()),
  ].join('\n')
}

function flattenStrings(value: unknown, path: string, out: [string, string][]): void {
  if (typeof value === 'string') {
    out.push([path, value])
  } else if (Array.isArray(value)) {
    value.forEach((entry, index) => flattenStrings(entry, `${path}[${index}]`, out))
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) flattenStrings(entry, `${path}.${key}`, out)
  }
}

function looksLikePreexistingEvidence(signal: GroundingSignal, basename: string): boolean {
  const index = signal.normalized.indexOf(basename)
  if (index < 0) return false
  const around = signal.normalized.slice(Math.max(0, index - 140), index + basename.length + 140)
  return !/\b(?:no such file|not found|not exist|cannot find|does not exist|no matches|error)\b/.test(around)
}

/**
 * Evidence that the path was already present before a visible mutating call.
 * A tool result observed before any mutating call (or after only a read/search
 * call) is positive pre-existence evidence. Absence of such evidence is not
 * proof a file is new; it merely means this guard cannot contradict "created".
 */
function preexistingBeforeMutation(path: string, evidence: SummaryGroundingEvidence): boolean {
  const normalized = normalizePath(path)
  const basename = displayBasename(normalized)
  if (basename.length === 0) return false
  let sawMutatingCall = false
  for (const signal of evidence.signals) {
    if (!signal.normalized.includes(basename)) continue
    if (signal.kind === 'tool-call') {
      const leaf = (signal.tool ?? '').split('.').at(-1) ?? ''
      if (MUTATING_TOOLS.has(leaf)) sawMutatingCall = true
      continue
    }
    if (signal.kind === 'tool-result' && !sawMutatingCall && looksLikePreexistingEvidence(signal, basename)) return true
  }
  return false
}

/**
 * Return JSONPath-like issues for a structurally valid checkpoint. Only
 * staged summaries opt into this audit; ordinary whole-turn summaries retain
 * their existing contract and schema is not modified.
 */
export function auditSummaryGrounding(checkpoint: TurnCheckpointV1, evidence: SummaryGroundingEvidence): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const allowedBasenames = new Set([...evidence.fileSpellings.keys()].map(displayBasename))
  const fields: [string, string][] = []
  flattenStrings(checkpoint, '$', fields)

  for (const [path, text] of fields) {
    // Goals/constraints may legitimately mention a tool the user wants or a
    // future path they plan to create. These checks target assertions about
    // what was actually changed/observed, not plans and quoted requirements.
    const claimsCompletedWork = path.startsWith('$.changes')
      || path.startsWith('$.decisions')
      || path.startsWith('$.facts')
      || path.startsWith('$.verification')
    if (!claimsCompletedWork) continue
    const seenFiles = new Set<string>()
    for (const match of text.matchAll(new RegExp(FILE_TOKEN_PATTERN, 'giu'))) {
      const token = match[0]
      const normalized = normalizePath(token)
      const basename = displayBasename(normalized)
      const key = normalized
      if (seenFiles.has(key)) continue
      seenFiles.add(key)
      if (!allowedBasenames.has(basename)) {
        issues.push({
          path,
          message: `没有依据的文件拼写“${token}”：该 basename 未在本轮原始可见证据中出现。不要猜相似文件名；改回证据中的精确路径，或删除该条目。`,
        })
      }
    }

    for (const runner of RUNNER_PATTERNS) {
      if (runner.pattern.test(text) && !evidence.observedRunners.has(runner.label)) {
        issues.push({
          path,
          message: `把测试 runner 写成“${runner.label}”，但本轮实际工具调用参数没有出现它。按实际调用原样记录；若是通过脚本或 unittest 执行，不要改写成 pytest。无法逐字确认就省略 command/runner 名称。`,
        })
      }
    }

    for (const match of text.matchAll(new RegExp(ERROR_TOKEN_PATTERN, 'g'))) {
      const errorName = match[0]
      if (!evidence.observedErrors.has(errorName)) {
        issues.push({
          path,
          message: `“${errorName}”没有在本轮工具输出中观察到，不能把猜测、隐藏推理或助手自述写成已发生的错误及因果。删除该诊断故事；只保留可见工具结果支持的事实。`,
        })
      }
    }
  }

  checkpoint.changes.forEach((change, index) => {
    if (change.state !== 'created') return
    const tokens = [...change.path.matchAll(new RegExp(FILE_TOKEN_PATTERN, 'giu'))].map(match => match[0])
    if (tokens.some(token => preexistingBeforeMutation(token, evidence))) {
      issues.push({
        path: `$.changes[${index}].state`,
        message: `state="created" 与可见证据冲突：较早的工具结果已经显示“${change.path}”存在。已有路径被覆盖/更新只能写 changed；只有读取写 inspected。除非有明确的创建证据，不要写 created。`,
      })
    }
  })

  return issues
}
