/**
 * dsh-reshape-context — per-turn structural checkpoints for DSH coding sessions.
 */

export {
  ReshapeContextEngine,
  ReshapeContextEngine as default,
} from './engine.ts'
export {
  Config,
  COMPRESSION_MODES,
  DEFAULT_COMPRESSION_MODE,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_REPAIR_ATTEMPTS,
  DEFAULT_MAX_STAGED_CALLS,
  MIN_STAGED_CALLS,
  MAX_STAGED_CALLS,
  DEFAULT_TIMEOUT_MS,
  readConfigValue,
  normalizeCompressionMode,
  resolveConfig,
} from './config.ts'
export type {
  ReshapeContextConfig,
  ResolvedReshapeContextConfig,
  VolatileValue,
  CompressionMode,
} from './config.ts'
export {
  ADAPTIVE_OUTPUT_FLOOR_TOKENS,
  ADAPTIVE_SOURCE_TOKENS_PER_OUTPUT_TOKEN,
  COMPRESSION_LEVELS,
  COMPRESSION_PROFILES,
  DEFAULT_COMPRESSION_LEVEL,
  DEFAULT_SUMMARY_BUDGET_MODE,
  SUMMARY_BUDGET_MODES,
  buildCompressionGuidance,
  planSummaryBudget,
} from './summary-policy.ts'
export type {
  CompressionLevel,
  SummaryBudgetMode,
  SummaryBudgetPlan,
  SummaryPolicyConfig,
} from './summary-policy.ts'
export {
  RESHAPE_CONTROL_SERVICE,
  snapshotFromConfig,
} from './control.ts'
export type {
  ReshapeContextControlSnapshot,
  ReshapeContextControlView,
} from './control.ts'
export {
  PROMPT_DIRECTIVE_FIELDS,
  PROMPT_DIRECTIVE_MAX_CHARS,
  PROMPT_LAYERS,
  normalizePromptDirective,
  promptDirectiveProblem,
  renderPromptDirective,
  validatePromptDirective,
  withPromptDirective,
} from './prompt-overrides.ts'
export type {
  PromptDirectiveField,
  PromptDirectiveValidation,
  PromptLayerId,
} from './prompt-overrides.ts'
export {
  PROMPT_BASELINES,
  PROMPT_CATALOG_SCHEMA,
  PROMPT_REPAIR_TEMPLATE_RAW_OUTPUT,
  buildPromptCatalog,
  promptDirectiveFromConfig,
} from './prompt-admin.ts'
export type {
  PromptCatalog,
  PromptCatalogLayer,
  PromptDirectiveConfig,
} from './prompt-admin.ts'
export {
  LARGE_TOOL_RESULT_MIN_CHARS,
  selectCurrentReplyRange,
  selectLatestReplyRange,
  isCompactedCheckpointRange,
  checkTurnRange,
} from './selection.ts'
export type { TurnRange, RangeRejection } from './selection.ts'
export {
  CheckpointInvalidError,
  DEFAULT_NATIVE_CLOUD_SUMMARY_MODEL,
  NATIVE_CLOUD_PROVIDER_PRIORITY,
  SummaryFallbackError,
  createReplySummaryOutcome,
  createStructuredSummary,
  createTextFallbackOutcome,
  createSummaryStagingBudget,
  StagedSummaryBudgetError,
  isNativeCloudProvider,
} from './summarize.ts'
export type {
  StructuredSummaryStrategy,
  SummaryBudgetObserver,
  SummaryObservation,
  StructuredSummaryOutcome,
} from './summarize.ts'
export {
  REPLY_SUMMARY_MAX_CHARS,
  REPLY_SUMMARY_MIN_SOURCE_CHARS,
  REPLY_SUMMARY_PROMPT,
  REPLY_SUMMARY_VERSION,
  REPLY_STAGE_EXTRACTION_PROMPT,
  REPLY_STAGE_MERGE_PROMPT,
  buildReplySummaryGuidance,
  buildReplySummaryPrompt,
  buildReplySummaryRepairPrompt,
  isReplySummaryTooShort,
  parseReplySummaryText,
  renderReplySummary,
  validateReplySummary,
} from './reply-checkpoint.ts'
export type {
  ReplySummaryV1,
  ReplySummaryValidationResult,
} from './reply-checkpoint.ts'
export {
  REPLY_SUMMARY_TABLE_LIMIT,
  forgetReplySummary,
  lookupReplySummary,
  rememberReplySummary,
  rewriteSubagentSettledMessage,
} from './subagent-reply.ts'
export type { ReplySummaryRecord } from './subagent-reply.ts'
export {
  TURN_CHECKPOINT_VERSION,
  validateTurnCheckpoint,
  parseTurnCheckpointText,
  renderTurnCheckpoint,
} from './checkpoint/index.ts'
export {
  INSPECTOR_NODE_CHAR_LIMIT,
  INSPECTOR_STATE_VERSION,
  INSPECTOR_SUMMARY_CHAR_LIMIT,
  RESHAPE_INSPECTOR_PROJECTION,
  applyInspectorEvent,
  fullInspectorVisibleText,
  initialInspectorState,
  inspectorNodeFromEvent,
  reshapeInspectorProjection,
} from './inspector.ts'
export type {
  InspectorCompaction,
  InspectorNode,
  InspectorNodeCategory,
  ReshapeContextInspectorView,
} from './inspector.ts'
export {
  COMPARE_ATTEMPT_HISTORY_LIMIT,
  COMPARE_ACTIVITY_HISTORY_LIMIT,
  COMPARE_COMPACTION_HISTORY_LIMIT,
  COMPARE_FULL_SNAPSHOT_LIMIT,
  COMPARE_STATE_VERSION,
  RESHAPE_COMPARE_PROJECTION,
  applyCompareEvent,
  correlateCompactionActivities,
  compareView,
  compareViewSchema,
  compareStateSchema,
  initialCompareState,
  metricsOfNodes,
  reshapeContextCompareProjection,
} from './context-compare.ts'
export type {
  CompareAttempt,
  CompareActivity,
  CompareActivityState,
  CompareCategoryMetrics,
  CompareCompaction,
  CompareMetrics,
  CompareNode,
  CompareState,
  ReshapeContextCompareView,
} from './context-compare.ts'
export type {
  TurnCheckpointV1,
  ValidationIssue,
  ValidationResult,
} from './checkpoint/index.ts'
export {
  RECALL_EXCERPT_CHARS,
  RECALL_INDEX_LIMIT,
  RECALL_QUERY_MAX_CHARS,
  RECALL_READ_CHARS,
  RECALL_SEARCH_LIMIT,
  RECALL_TOOL_NAME,
  buildRecallIndex,
  collectRecallableOriginals,
  createRecallTool,
  readRecall,
  renderRecallValue,
  searchRecall,
} from './recall.ts'
export type {
  RecallEntryView,
  RecallIndexValue,
  RecallNotFoundValue,
  RecallReadValue,
  RecallSearchValue,
  RecallToolValue,
  RecallableOriginal,
} from './recall.ts'
