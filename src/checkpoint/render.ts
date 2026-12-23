/**
 * TurnCheckpointV1 的确定性中文 Markdown 渲染。
 *
 * 纯函数：不调用模型、不重新校验、不读取时钟或环境。
 * 前置条件：checkpoint 来自 validateTurnCheckpoint / parseTurnCheckpointText 的成功结果。
 * 输出只包含固定栏目、固定占位符和经校验的字段原文；不做 JSON 转义、不做 Markdown 转义，
 * 不添加 DSH 的 preamble 或 <compacted-summary> 标签。
 */

import type {
  TurnCheckpointChange,
  TurnCheckpointDecision,
  TurnCheckpointFact,
  TurnCheckpointV1,
  TurnCheckpointVerification,
} from './schema.ts';

/** 空数组和空文本字段的统一占位符。 */
export const CHECKPOINT_EMPTY_PLACEHOLDER = '（无）';

/** 渲染栏目的固定顺序。 */
export const CHECKPOINT_SECTION_ORDER = [
  '本轮目标',
  '本轮状态',
  '约束',
  '变化',
  '决定',
  '事实与来源',
  '验证',
  '阻塞',
  '下一步',
  '未决问题',
] as const;

function hasText(value: string | undefined): value is string {
  return value !== undefined && value.length > 0;
}

function withPlaceholder(value: string): string {
  return value.length > 0 ? value : CHECKPOINT_EMPTY_PLACEHOLDER;
}

/** 字符串数组渲染成 Markdown 列表；空数组和空字符串条目都使用统一占位。 */
function renderList(items: readonly string[]): string {
  if (items.length === 0) {
    return `- ${CHECKPOINT_EMPTY_PLACEHOLDER}`;
  }
  return items.map((item) => `- ${withPlaceholder(item)}`).join('\n');
}

function renderChange(change: TurnCheckpointChange): string {
  const parts = [withPlaceholder(change.path), change.state];
  if (hasText(change.note)) parts.push(change.note);
  return `- ${parts.join(' — ')}`;
}

function renderChanges(changes: readonly TurnCheckpointChange[]): string {
  if (changes.length === 0) {
    return `- ${CHECKPOINT_EMPTY_PLACEHOLDER}`;
  }
  return changes.map(renderChange).join('\n');
}

function renderDecision(decision: TurnCheckpointDecision): string {
  const parts = [withPlaceholder(decision.choice)];
  if (hasText(decision.reason)) parts.push(decision.reason);
  return `- ${parts.join(' — ')}`;
}

function renderDecisions(decisions: readonly TurnCheckpointDecision[]): string {
  if (decisions.length === 0) {
    return `- ${CHECKPOINT_EMPTY_PLACEHOLDER}`;
  }
  return decisions.map(renderDecision).join('\n');
}

function renderFact(fact: TurnCheckpointFact): string {
  let line = withPlaceholder(fact.claim);
  if (hasText(fact.source)) line += ` — 来源：${fact.source}`;
  return `- ${line}`;
}

function renderFacts(facts: readonly TurnCheckpointFact[]): string {
  if (facts.length === 0) {
    return `- ${CHECKPOINT_EMPTY_PLACEHOLDER}`;
  }
  return facts.map(renderFact).join('\n');
}

/**
 * 有 command 时按 `command` — status — note 的顺序；command/note 为空（或省略）时不出空分隔符。
 */
function renderVerification(item: TurnCheckpointVerification): string {
  const parts: string[] = [];
  if (hasText(item.command)) parts.push(`\`${item.command}\``);
  parts.push(item.status);
  if (hasText(item.note)) parts.push(item.note);
  return `- ${parts.join(' — ')}`;
}

function renderVerifications(items: readonly TurnCheckpointVerification[]): string {
  if (items.length === 0) {
    return `- ${CHECKPOINT_EMPTY_PLACEHOLDER}`;
  }
  return items.map(renderVerification).join('\n');
}

/**
 * 渲染为顺序稳定的中文 Markdown 交接卡（无尾随换行）。
 *
 * 只输出有内容的栏目：空数组不生成标题和 `- （无）` 占位，避免把大量
 * 无效标题带入后续轮次。目标始终存在（空时用占位符），状态也始终输出。
 * 旧会话里已经提交的文本不做改写；字段原文不转义。
 */
export function renderTurnCheckpoint(checkpoint: TurnCheckpointV1): string {
  const lines = [
    `【本轮目标】${withPlaceholder(checkpoint.goal)}`,
    `【本轮状态】${checkpoint.status}`,
  ];
  if (checkpoint.constraints.length > 0) lines.push(`【约束】\n${renderList(checkpoint.constraints)}`);
  if (checkpoint.changes.length > 0) lines.push(`【变化】\n${renderChanges(checkpoint.changes)}`);
  if (checkpoint.decisions.length > 0) lines.push(`【决定】\n${renderDecisions(checkpoint.decisions)}`);
  if (checkpoint.facts.length > 0) lines.push(`【事实与来源】\n${renderFacts(checkpoint.facts)}`);
  if (checkpoint.verification.length > 0) lines.push(`【验证】\n${renderVerifications(checkpoint.verification)}`);
  if (checkpoint.blockers.length > 0) lines.push(`【阻塞】\n${renderList(checkpoint.blockers)}`);
  if (checkpoint.nextSteps.length > 0) lines.push(`【下一步】\n${renderList(checkpoint.nextSteps)}`);
  if (checkpoint.openQuestions.length > 0) lines.push(`【未决问题】\n${renderList(checkpoint.openQuestions)}`);
  return lines.join('\n');
}
