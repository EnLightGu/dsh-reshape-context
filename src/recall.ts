/**
 * Explicit, read-only recall of original text hidden by committed checkpoints.
 *
 * The model normally sees checkpoints instead of the messages they replaced.
 * This tool lets it ask for the exact visible wording of those originals. It is
 * deliberately narrower than a session dump: only message nodes that a
 * successful summary actually shadowed are eligible, currently visible nodes
 * are excluded, and reasoning / provider raw output are never returned.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

import {
  fullInspectorVisibleText,
  inspectorNodeFromEvent,
  type InspectorNodeCategory,
} from './inspector.ts'

export const RECALL_TOOL_NAME = 'reshape_recall'
/** Bounded discovery output: enough to orient the model without dumping the log. */
export const RECALL_INDEX_LIMIT = 20
export const RECALL_SEARCH_LIMIT = 5
export const RECALL_EXCERPT_CHARS = 240
/** One read call returns at most this much visible text; continue with nextOffset. */
export const RECALL_READ_CHARS = 4000
export const RECALL_QUERY_MAX_CHARS = 200

type LooseRecord = Record<string, unknown>

function record(value: unknown): LooseRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as LooseRecord
    : {}
}

function eventSurfaceOp(event: SessionEvent): unknown {
  return (event as unknown as { surfaceOp?: unknown }).surfaceOp
}

function seqList(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.filter((seq): seq is number => (
    typeof seq === 'number' && Number.isInteger(seq) && seq >= 0
  ))
}

/** One original surfaced only when a model asks to read it. */
export interface RecallableOriginal {
  readonly seq: number
  readonly category: InspectorNodeCategory
  readonly sourceKind: string
  /** Complete visible text length in UTF-16 code units. */
  readonly chars: number
  readonly hiddenReasoningChars: number
  /** Complete visible text, never hidden reasoning or provider rawOutput. */
  readonly text: string
}

/**
 * Collect only originals that were replaced by a committed checkpoint:
 * `compaction/summary` must be immediately followed by the checkpoint
 * `surfaceOp.replace`. A failed summary, preview command output, current
 * surface, system prompt, old checkpoint and raw reasoning are not recallable.
 */
export function collectRecallableOriginals(
  events: readonly SessionEvent[],
  currentSurfaceSeqs: readonly number[] = [],
): RecallableOriginal[] {
  let pendingShadowed: readonly number[] | null = null
  const ordered: number[] = []
  const seen = new Set<number>()
  for (const event of events) {
    if (event.type === 'compaction/summary') {
      pendingShadowed = seqList(record((event as unknown as { data?: unknown }).data).shadowedSeqs)
      continue
    }
    if (pendingShadowed === null) continue
    const op = record(eventSurfaceOp(event))
    if (op.op === 'replace' && inspectorNodeFromEvent(event).category === 'checkpoint') {
      for (const seq of pendingShadowed) {
        if (!seen.has(seq)) {
          seen.add(seq)
          ordered.push(seq)
        }
      }
    }
    // The pending summary applies only to the adjacent replacement. Any other
    // event (including compaction/end without a replace) ends the handshake.
    pendingShadowed = null
  }

  const bySeq = new Map<number, SessionEvent>()
  for (const event of events) bySeq.set(Number((event as unknown as { seq: number }).seq), event)
  const active = new Set(currentSurfaceSeqs)
  const result: RecallableOriginal[] = []
  for (const seq of ordered) {
    if (active.has(seq)) continue
    const event = bySeq.get(seq)
    if (event === undefined) continue
    const node = inspectorNodeFromEvent(event)
    if (node.category !== 'user' && node.category !== 'context'
      && node.category !== 'assistant' && node.category !== 'tool') continue
    const visible = fullInspectorVisibleText(event)
    // A reasoning-only assistant message has no recallable visible text. Do not
    // create an entry that would tempt returning hidden reasoning.
    if (visible.chars === 0) continue
    result.push({
      seq,
      category: node.category,
      sourceKind: node.sourceKind ?? '',
      chars: visible.chars,
      hiddenReasoningChars: visible.hiddenReasoningChars,
      text: visible.text,
    })
  }
  return result
}

export interface RecallEntryView {
  readonly seq: number
  readonly category: string
  readonly sourceKind: string
  readonly chars: number
  readonly hiddenReasoningChars: number
  readonly matchCount: number
  readonly excerpt: string
}

export interface RecallIndexValue {
  readonly kind: 'index'
  readonly total: number
  readonly entries: RecallEntryView[]
  readonly hasMore: boolean
}

export interface RecallSearchValue {
  readonly kind: 'search'
  readonly query: string
  readonly totalMatches: number
  readonly entries: RecallEntryView[]
  readonly hasMore: boolean
}

export interface RecallReadValue {
  readonly kind: 'read'
  readonly seq: number
  readonly category: string
  readonly sourceKind: string
  readonly chars: number
  readonly hiddenReasoningChars: number
  readonly offset: number
  readonly returnedChars: number
  readonly nextOffset: number
  readonly hasMore: boolean
  readonly text: string
}

export interface RecallNotFoundValue {
  readonly kind: 'not_found'
  readonly seq: number
  readonly total: number
}

export type RecallToolValue =
  | RecallIndexValue
  | RecallSearchValue
  | RecallReadValue
  | RecallNotFoundValue

function excerptAround(
  text: string,
  matchIndex: number,
  maxChars: number = RECALL_EXCERPT_CHARS,
): string {
  if (text.length <= maxChars) return text
  let start = Math.max(0, matchIndex - Math.floor(maxChars / 3))
  let end = Math.min(text.length, start + maxChars)
  if (end - start < maxChars) start = Math.max(0, end - maxChars)
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

function entryView(original: RecallableOriginal, matchCount: number, excerpt: string): RecallEntryView {
  return {
    seq: original.seq,
    category: original.category,
    sourceKind: original.sourceKind,
    chars: original.chars,
    hiddenReasoningChars: original.hiddenReasoningChars,
    matchCount,
    excerpt,
  }
}

/** Bounded index: short excerpts only, newest recallable originals are not privileged. */
export function buildRecallIndex(originals: readonly RecallableOriginal[]): RecallIndexValue {
  const shown = originals.slice(0, RECALL_INDEX_LIMIT)
  return {
    kind: 'index',
    total: originals.length,
    entries: shown.map(original => entryView(original, 0, excerptAround(original.text, 0))),
    hasMore: originals.length > shown.length,
  }
}

function countMatches(haystack: string, needle: string): number {
  if (needle.length === 0) return 0
  let count = 0
  let from = 0
  for (;;) {
    const found = haystack.indexOf(needle, from)
    if (found < 0) return count
    count += 1
    from = found + needle.length
  }
}

/** Case-insensitive literal substring search over rememberable full visible text. */
export function searchRecall(
  originals: readonly RecallableOriginal[],
  rawQuery: string,
): RecallSearchValue {
  const query = rawQuery.trim()
  const needle = query.toLowerCase()
  const matches = originals.flatMap((original) => {
    const found = original.text.toLowerCase().indexOf(needle)
    if (found < 0) return []
    const count = countMatches(original.text.toLowerCase(), needle)
    return [entryView(original, count, excerptAround(original.text, found))]
  })
  const shown = matches.slice(0, RECALL_SEARCH_LIMIT)
  return {
    kind: 'search',
    query,
    totalMatches: matches.length,
    entries: shown,
    hasMore: matches.length > shown.length,
  }
}

/** Read a bounded page. Offsets count UTF-16 code units, matching JS slice. */
export function readRecall(
  originals: readonly RecallableOriginal[],
  seq: number,
  offset: number,
): RecallReadValue | RecallNotFoundValue {
  const original = originals.find(entry => entry.seq === seq)
  if (original === undefined) return { kind: 'not_found', seq, total: originals.length }
  const text = original.text.slice(offset, offset + RECALL_READ_CHARS)
  const nextOffset = offset + text.length
  const hasMore = nextOffset < original.text.length
  return {
    kind: 'read',
    seq: original.seq,
    category: original.category,
    sourceKind: original.sourceKind,
    chars: original.chars,
    hiddenReasoningChars: original.hiddenReasoningChars,
    offset,
    returnedChars: text.length,
    nextOffset: hasMore ? nextOffset : 0,
    hasMore,
    text,
  }
}

function renderEntry(entry: RecallEntryView): string {
  const matches = entry.matchCount > 0 ? ` · 命中 ${entry.matchCount} 次` : ''
  const hidden = entry.hiddenReasoningChars > 0
    ? ` · 已省略隐藏 reasoning ${entry.hiddenReasoningChars} 字符`
    : ''
  return `[seq ${entry.seq} · ${entry.category} · 可见原文 ${entry.chars} 字符${matches}${hidden}]\n${entry.excerpt}`
}

/** Human/model-readable projection of the canonical, already validated value. */
export function renderRecallValue(value: RecallToolValue): string {
  if (value.kind === 'index') {
    if (value.entries.length === 0) {
      return '当前会话没有可召回的原文：这里只包含已被已提交检查点实际替换、且当前不可见的原文消息。当前上下文可能尚未压缩，或只有被压缩的隐藏 reasoning/旧检查点。预览候选和命令日志不在此范围内。'
    }
    const lines = [
      `可召回原文索引：共 ${value.total} 个被检查点遮罩的可见原文节点，${value.hasMore ? `仅显示前 ${value.entries.length} 个；用 query 搜索其余原文` : `显示全部 ${value.entries.length} 个`}。`,
      '这些是历史原文，不是当前模型上下文，以下仅为短摘录。要读完整可见原文，调用本工具并传 seq 与 offset（先用 offset 0）。不包含隐藏 reasoning 或 provider 原始输出。',
    ]
    for (const entry of value.entries) lines.push('', renderEntry(entry))
    return lines.join('\n')
  }
  if (value.kind === 'search') {
    if (value.entries.length === 0) {
      return `在 ${value.query ? `可召回的隐藏原文中匹配 “${value.query}”` : '隐藏原文中'} 没有找到可见文本。可先不带 query 列出索引；隐藏 reasoning、旧检查点和 provider 原始输出不可搜索。`
    }
    const lines = [
      `可召回隐藏原文搜索 “${value.query}”：${value.totalMatches} 个节点匹配，${value.hasMore ? `仅显示前 ${value.entries.length} 个` : '已显示全部匹配节点'}。`,
      '以下是命中位置附近的短摘录，不是当前模型上下文。要读完整可见原文，传匹配结果的 seq 与 offset=0；不包含隐藏 reasoning。',
    ]
    for (const entry of value.entries) lines.push('', renderEntry(entry))
    if (value.hasMore) lines.push('', `还有 ${value.totalMatches - value.entries.length} 个匹配未显示；请使用更具体的关键词。`)
    return lines.join('\n')
  }
  if (value.kind === 'not_found') {
    return `seq ${value.seq} 不在可召回原文中。只能读取索引或搜索结果列出的 seq；当前会话有 ${value.total} 个可召回节点。请先不带 seq 列出索引，或用 query 搜索；不要猜测 seq。`
  }
  const hiddenNote = value.hiddenReasoningChars > 0
    ? `；另有 ${value.hiddenReasoningChars} 字符隐藏 reasoning 永不返回`
    : ''
  const next = value.hasMore
    ? `还有更多：继续调用 ${RECALL_TOOL_NAME}，seq=${value.seq}，offset=${value.nextOffset}。`
    : '已到该节点可见原文末尾。'
  return [
    `seq ${value.seq} · ${value.category} · 可见原文 ${value.chars} 字符${value.sourceKind ? ` · sourceKind=${value.sourceKind}` : ''}${hiddenNote}。`,
    `读取范围：offset ${value.offset}，本次返回 ${value.returnedChars} 字符（单次上限 ${RECALL_READ_CHARS}）。${next}`,
    '这是已提交检查点遮罩的历史原文，是只读召回；不会改变当前上下文或检查点。',
    '--- 原文开始 ---',
    value.text,
    '--- 原文结束 ---',
  ].join('\n')
}

const ENTRY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    seq: { type: 'integer', required: true },
    category: { type: 'string', required: true },
    sourceKind: { type: 'string', required: true },
    chars: { type: 'integer', required: true },
    hiddenReasoningChars: { type: 'integer', required: true },
    matchCount: { type: 'integer', required: true },
    excerpt: { type: 'string', required: true },
  },
} as const

const READ_KEYS = {
  kind: { type: 'string', const: 'read', required: true },
  seq: { type: 'integer', required: true },
  category: { type: 'string', required: true },
  sourceKind: { type: 'string', required: true },
  chars: { type: 'integer', required: true },
  hiddenReasoningChars: { type: 'integer', required: true },
  offset: { type: 'integer', required: true },
  returnedChars: { type: 'integer', required: true },
  nextOffset: { type: 'integer', required: true },
  hasMore: { type: 'boolean', required: true },
  text: { type: 'string', required: true },
} as const

/**
 * Construct the typed tool definition. Kept separate from registration so unit
 * tests and other hosts can validate schema/behavior without a full Cordis root.
 */
export function createRecallTool() {
  return defineTool({
    name: RECALL_TOOL_NAME,
    description: 'Recall exact visible text from original messages that were replaced by a committed compaction checkpoint in this session. Use this when a summary may have lost exact wording, paths, error messages, requirements or values; do not guess omitted details. Read-only: it never changes context, checkpoints, settings or routing. It returns only historical visible message text, never hidden reasoning or provider raw output. Each call is bounded; paginate with nextOffset.',
    parameters: {
      query: {
        type: 'string',
        description: 'Literal, case-insensitive keyword or phrase to find in recallable original messages. Omit query and seq to list an index with short excerpts. Maximum 200 characters. Cannot be combined with seq.',
      },
      seq: {
        type: 'integer',
        description: 'Exact original event seq from an earlier index/search result. Reads its complete visible text up to 4000 characters per call. Do not guess seq values. Cannot be combined with query.',
      },
      offset: {
        type: 'integer',
        description: 'UTF-16 character offset for reading a seq, default 0. To continue a long original, use nextOffset from the previous read. Only valid with seq.',
      },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string', const: 'index', required: true },
              total: { type: 'integer', required: true },
              entries: { type: 'array', items: ENTRY_SCHEMA, required: true },
              hasMore: { type: 'boolean', required: true },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string', const: 'search', required: true },
              query: { type: 'string', required: true },
              totalMatches: { type: 'integer', required: true },
              entries: { type: 'array', items: ENTRY_SCHEMA, required: true },
              hasMore: { type: 'boolean', required: true },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            properties: READ_KEYS,
          },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string', const: 'not_found', required: true },
              seq: { type: 'integer', required: true },
              total: { type: 'integer', required: true },
            },
          },
        ],
      },
      render(_args, value) {
        return [{ type: 'text', text: renderRecallValue(value as RecallToolValue) }]
      },
    },
    isConcurrencySafe() {
      return true
    },
    async execute(args, exec): Promise<RecallToolValue> {
      const hasSeq = args.seq !== undefined
      const rawQuery = args.query
      const trimmedQuery = typeof rawQuery === 'string' ? rawQuery.trim() : ''
      const hasQuery = trimmedQuery.length > 0
      const offset = args.offset ?? 0
      if (!Number.isInteger(offset) || offset < 0) {
        throw new Error('reshape_recall 的 offset 必须是非负整数。')
      }
      if (hasSeq && !Number.isInteger(args.seq)) {
        throw new Error('reshape_recall 的 seq 必须是整数。')
      }
      if (hasSeq && hasQuery) {
        throw new Error('reshape_recall 的 seq 与 query 不能同时提供：读取原文时只传 seq/offset；检索时只传 query。')
      }
      if (!hasSeq && offset !== 0) {
        throw new Error('reshape_recall 的 offset 只能与 seq 一起使用；列出索引或搜索时不要传 offset。')
      }
      if (rawQuery !== undefined && rawQuery.length > RECALL_QUERY_MAX_CHARS) {
        throw new Error(`reshape_recall 的 query 最长 ${RECALL_QUERY_MAX_CHARS} 个字符。`)
      }
      const agent = exec.agent
      if (agent === undefined) {
        throw new Error('reshape_recall 只能由带会话的模型工具调用使用。')
      }
      exec.signal.throwIfAborted()
      const events = await agent.session.readEvents()
      exec.signal.throwIfAborted()
      const originals = collectRecallableOriginals(events, [...agent.session.surface.nodes])
      if (hasSeq) return readRecall(originals, args.seq as number, offset)
      if (hasQuery) return searchRecall(originals, trimmedQuery)
      return buildRecallIndex(originals)
    },
  })
}
