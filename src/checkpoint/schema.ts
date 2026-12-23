/**
 * TurnCheckpointV1 的纯领域 schema 与严格校验。
 *
 * 这里只做结构、类型、枚举与长度校验，不判断语义真伪，也不访问模型或 DSH 运行环境。
 * 字符串长度按 Unicode 码点计数，不按 UTF-16 code unit 计数。
 */

export const TURN_CHECKPOINT_VERSION = 1 as const;
export const TURN_CHECKPOINT_MAX_STRING_LENGTH = 400;
export const TURN_CHECKPOINT_MAX_ARRAY_LENGTH = 16;
/** 一次校验最多返回的 issue 数；超出后仍继续判定，但不再收集。 */
export const TURN_CHECKPOINT_MAX_ISSUES = 64;

export const TURN_CHECKPOINT_STATUSES = ['completed', 'partial', 'blocked'] as const;
export const TURN_CHECKPOINT_CHANGE_STATES = ['changed', 'created', 'deleted', 'inspected'] as const;
export const TURN_CHECKPOINT_VERIFICATION_STATUSES = ['passed', 'failed', 'not_run'] as const;

export type TurnCheckpointStatus = (typeof TURN_CHECKPOINT_STATUSES)[number];
export type TurnCheckpointChangeState = (typeof TURN_CHECKPOINT_CHANGE_STATES)[number];
export type TurnCheckpointVerificationStatus = (typeof TURN_CHECKPOINT_VERIFICATION_STATUSES)[number];

export interface TurnCheckpointChange {
  /** 原文中的精确文件路径或符号。 */
  path: string;
  state: TurnCheckpointChangeState;
  /** 改了什么、当前结果；不要整段贴代码。 */
  note?: string;
}

export interface TurnCheckpointDecision {
  choice: string;
  reason?: string;
}

export interface TurnCheckpointFact {
  /** 用户陈述或工具结果支持的信息；source 必须保留依据，不把用户陈述自动视为独立验证。 */
  claim: string;
  source?: string;
}

export interface TurnCheckpointVerification {
  command?: string;
  status: TurnCheckpointVerificationStatus;
  /** 关键断言或错误摘要；不放整段日志。 */
  note: string;
}

export interface TurnCheckpointV1 {
  version: typeof TURN_CHECKPOINT_VERSION;
  /** 本轮用户要求与验收条件；只描述本轮。 */
  goal: string;
  /** 仅本轮结果，不代表整个任务已完成。 */
  status: TurnCheckpointStatus;
  constraints: string[];
  changes: TurnCheckpointChange[];
  decisions: TurnCheckpointDecision[];
  /** 有依据的事实与来源；只依据用户陈述时须在 source 标明未独立验证。 */
  facts: TurnCheckpointFact[];
  verification: TurnCheckpointVerification[];
  blockers: string[];
  nextSteps: string[];
  openQuestions: string[];
}

/** path 是 JSONPath 风格的字段位置，例如 `$`、`$.goal`、`$.changes[0].state`。 */
export interface ValidationIssue {
  path: string;
  message: string;
}

/** 成功时 value 已通过全部校验；失败时只返回结构化 issues，不抛异常。 */
export type ValidationResult =
  | { ok: true; value: TurnCheckpointV1; issues: [] }
  | { ok: false; issues: ValidationIssue[] };

interface IssueSink {
  readonly issues: ValidationIssue[];
  add(path: string, message: string): void;
}

type ItemValidator = (item: unknown, path: string, sink: IssueSink) => void;

const ROOT_FIELDS: ReadonlySet<string> = new Set([
  'version',
  'goal',
  'status',
  'constraints',
  'changes',
  'decisions',
  'facts',
  'verification',
  'blockers',
  'nextSteps',
  'openQuestions',
]);

const CHANGE_FIELDS: ReadonlySet<string> = new Set(['path', 'state', 'note']);
const DECISION_FIELDS: ReadonlySet<string> = new Set(['choice', 'reason']);
const FACT_FIELDS: ReadonlySet<string> = new Set(['claim', 'source']);
const VERIFICATION_FIELDS: ReadonlySet<string> = new Set(['command', 'status', 'note']);

function createIssueSink(): IssueSink {
  const issues: ValidationIssue[] = [];

  return {
    issues,
    add(path, message) {
      if (issues.length < TURN_CHECKPOINT_MAX_ISSUES) {
        issues.push({ path, message });
      }
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describeType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function codePointLength(value: string): number {
  let length = 0;
  for (const _codePoint of value) {
    length += 1;
  }
  return length;
}

function fieldPath(parentPath: string, key: string): string {
  return `${parentPath}.${key}`;
}

function rejectUnknownFields(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  sink: IssueSink,
): void {
  for (const key of Object.keys(record).sort()) {
    if (!allowed.has(key)) {
      sink.add(fieldPath(path, key), '未知字段');
    }
  }
}

function validateString(value: unknown, path: string, sink: IssueSink): void {
  if (typeof value !== 'string') {
    sink.add(path, `应为字符串，实际为 ${describeType(value)}`);
    return;
  }

  const length = codePointLength(value);
  if (length > TURN_CHECKPOINT_MAX_STRING_LENGTH) {
    sink.add(
      path,
      `字符串长度 ${length} 超过上限 ${TURN_CHECKPOINT_MAX_STRING_LENGTH}（按 Unicode 码点计）`,
    );
  }
}

/**
 * 校验一个自身属性。
 * required=true 时缺字段报“缺少必填字段”；required=false 时缺字段合法，但一旦出现就必须是合法字符串。
 */
function validateStringField(
  record: Record<string, unknown>,
  key: string,
  parentPath: string,
  required: boolean,
  sink: IssueSink,
): void {
  const path = fieldPath(parentPath, key);
  if (!Object.hasOwn(record, key)) {
    if (required) sink.add(path, '缺少必填字段');
    return;
  }
  validateString(record[key], path, sink);
}

function validateEnumField<T extends string>(
  record: Record<string, unknown>,
  key: string,
  parentPath: string,
  allowed: readonly T[],
  sink: IssueSink,
): void {
  const path = fieldPath(parentPath, key);
  if (!Object.hasOwn(record, key)) {
    sink.add(path, '缺少必填字段');
    return;
  }

  const value = record[key];
  if (typeof value !== 'string') {
    sink.add(path, `应为 ${allowed.join('、')} 之一，实际为 ${describeType(value)}`);
    return;
  }
  if (!(allowed as readonly string[]).includes(value)) {
    sink.add(path, `非法枚举值；应为 ${allowed.join('、')} 之一`);
  }
}

/**
 * 校验一个必填数组字段。
 * 超过长度上限时先记一条长度 issue；只检查前 MAX 项，避免对恶意超长输入做无界工作。
 */
function validateArrayField(
  record: Record<string, unknown>,
  key: string,
  parentPath: string,
  sink: IssueSink,
  validateItem: ItemValidator,
): void {
  const path = fieldPath(parentPath, key);
  if (!Object.hasOwn(record, key)) {
    sink.add(path, '缺少必填字段');
    return;
  }

  const value = record[key];
  if (!Array.isArray(value)) {
    sink.add(path, `应为数组，实际为 ${describeType(value)}`);
    return;
  }

  if (value.length > TURN_CHECKPOINT_MAX_ARRAY_LENGTH) {
    sink.add(
      path,
      `数组长度 ${value.length} 超过上限 ${TURN_CHECKPOINT_MAX_ARRAY_LENGTH}`,
    );
  }

  const checkedLength = Math.min(value.length, TURN_CHECKPOINT_MAX_ARRAY_LENGTH);
  for (let index = 0; index < checkedLength; index += 1) {
    validateItem(value[index], `${path}[${index}]`, sink);
  }
}

function validateChange(item: unknown, path: string, sink: IssueSink): void {
  if (!isRecord(item)) {
    sink.add(path, `应为对象，实际为 ${describeType(item)}`);
    return;
  }

  rejectUnknownFields(item, CHANGE_FIELDS, path, sink);
  validateStringField(item, 'path', path, true, sink);
  validateEnumField(item, 'state', path, TURN_CHECKPOINT_CHANGE_STATES, sink);
  validateStringField(item, 'note', path, false, sink);
}

function validateDecision(item: unknown, path: string, sink: IssueSink): void {
  if (!isRecord(item)) {
    sink.add(path, `应为对象，实际为 ${describeType(item)}`);
    return;
  }

  rejectUnknownFields(item, DECISION_FIELDS, path, sink);
  validateStringField(item, 'choice', path, true, sink);
  validateStringField(item, 'reason', path, false, sink);
}

function validateFact(item: unknown, path: string, sink: IssueSink): void {
  if (!isRecord(item)) {
    sink.add(path, `应为对象，实际为 ${describeType(item)}`);
    return;
  }

  rejectUnknownFields(item, FACT_FIELDS, path, sink);
  validateStringField(item, 'claim', path, true, sink);
  validateStringField(item, 'source', path, false, sink);
}

function validateVerification(item: unknown, path: string, sink: IssueSink): void {
  if (!isRecord(item)) {
    sink.add(path, `应为对象，实际为 ${describeType(item)}`);
    return;
  }

  rejectUnknownFields(item, VERIFICATION_FIELDS, path, sink);
  validateStringField(item, 'command', path, false, sink);
  validateEnumField(item, 'status', path, TURN_CHECKPOINT_VERIFICATION_STATUSES, sink);
  validateStringField(item, 'note', path, true, sink);
}

function validateCheckpointFields(record: Record<string, unknown>, sink: IssueSink): void {
  rejectUnknownFields(record, ROOT_FIELDS, '$', sink);

  if (!Object.hasOwn(record, 'version')) {
    sink.add('$.version', '缺少必填字段');
  } else if (record.version !== TURN_CHECKPOINT_VERSION) {
    sink.add('$.version', `version 必须为数字 ${TURN_CHECKPOINT_VERSION}`);
  }

  validateStringField(record, 'goal', '$', true, sink);
  validateEnumField(record, 'status', '$', TURN_CHECKPOINT_STATUSES, sink);

  validateArrayField(record, 'constraints', '$', sink, validateString);
  validateArrayField(record, 'changes', '$', sink, validateChange);
  validateArrayField(record, 'decisions', '$', sink, validateDecision);
  validateArrayField(record, 'facts', '$', sink, validateFact);
  validateArrayField(record, 'verification', '$', sink, validateVerification);
  validateArrayField(record, 'blockers', '$', sink, validateString);
  validateArrayField(record, 'nextSteps', '$', sink, validateString);
  validateArrayField(record, 'openQuestions', '$', sink, validateString);
}

/**
 * 严格校验一个 unknown 值是否为 TurnCheckpointV1。
 * 所有顶层字段必填；对象（顶层和嵌套）拒绝未知字段；数组可以为空；可选属性可省略但不可为 undefined/null。
 * 空字符串在结构上合法（是否值得写由提示词和语义层约束）。
 */
export function validateTurnCheckpoint(value: unknown): ValidationResult {
  const sink = createIssueSink();

  if (!isRecord(value)) {
    sink.add('$', `检查点应为 JSON 对象，实际为 ${describeType(value)}`);
    return { ok: false, issues: sink.issues };
  }

  validateCheckpointFields(value, sink);

  if (sink.issues.length > 0) {
    return { ok: false, issues: sink.issues };
  }

  return { ok: true, value: value as unknown as TurnCheckpointV1, issues: [] };
}

/**
 * 解析模型文本并校验。只接受 JSON 及其前后空白；Markdown 代码围栏、JSON 之外的 prose、
 * 注释、尾逗号等都会作为 issues 返回，不抛到调用方。
 */
export function parseTurnCheckpointText(text: string): ValidationResult {
  if (typeof text !== 'string') {
    return {
      ok: false,
      issues: [{ path: '$', message: `检查点文本应为字符串，实际为 ${describeType(text)}` }],
    };
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, issues: [{ path: '$', message: `JSON 解析失败：${detail}` }] };
  }

  return validateTurnCheckpoint(value);
}
