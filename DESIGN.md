# reshape-context 架构与契约

> 1.0.0-rc.6 · 公开试用版。

当前开发方向见第 3.1 节的 rc.6 两维摘要策略。以下 rc.5 版本与验证数字是历史基线。

**历史版本：1.0.0-rc.5（2026-12-21，开发候选，未发布）**。rc.5 把 rc.4 仍保留的两条压缩路径（正常轮末回答摘要、压力/溢出/模型切换整轮救生）**完全统一为回答摘要 `ReplySummaryV1`**，并把当前答案单元中支撑结论的工具调用与工具结果纳入同一份证据输入。rc.1–rc.4 的包、证据与设计说明仅作历史追溯（[docs/archive](docs/archive/)、CHANGELOG 与 `.preview/qa-*`）。面向使用和开发步骤分别看 [USER_GUIDE](docs/USER_GUIDE.md) 与 [DEVELOPER_GUIDE](docs/DEVELOPER_GUIDE.md)。

**当前验证状态（rc.5）**：最终 `npm.cmd run verify` 退出 0：**231 tests / 231 pass / 0 fail / 0 skipped**，release ok `1.0.0-rc.5`，**121 archive files**。最终 tgz 字节/SHA-256 与安装身份见 `.preview/qa-reply-rc5/final-delivery.json` / `install-identity.json`；重装隔离 preview 后 archive=installed=121 个文件且逐字节一致。隔离 preview 的真实模型/浏览器验收只覆盖正常轮末自动 `turn-stopping` 的一次接受场景：36 字最终回复 + 同轮工具证据（3 个被替换节点）→ 178 字回答摘要，保留只出现于 tool/result 的关键数字；`verification.json` 10 个机械 check 全 true，证据见 `.preview/qa-reply-rc5/FINDINGS.md`。手动候选/预览/`/compact` 与 provider 失败/取消/超时仅自动测试覆盖；前两次极端 bare-token 尝试的摘要退化是质量局限（提示词已加强，非硬保证，详见 HANDOFF）。rc.4 的 246/125、包身份与 `.preview/qa-reply-rc4/` 是上一轮历史，不是 rc.5 结果。

## 1. 问题边界

一轮编码往往包含几十个工具步骤。后续接续需要的是结论、证据和下一步，而不是把整轮日志原样重放。`dsh-reshape-context` 是 DSH 的 per-turn compaction plugin，rc.5 只有一种压缩：

- 在真正的 DSH 生命周期里整理**当前轮的答案单元**：它就是当前轮最后一个 user/注入边界之后的连续 assistant/tool 节点，从产生最终回答的 assistant 可见文字开始直到可见最终 assistant 结尾；
- 无工具时选区仍只是当前轮最后一条带可见文本的 assistant 最终回复；带工具时范围还包含 tool-call 参数、tool/result 文本与错误状态（`toolCallId` / `isError`）、图片/文件占位；**不包含**任何 user/注入消息、System 或隐藏 reasoning；
- 用一份严格、可核验且紧凑的 `ReplySummaryV1 {version: 1, summary}` 回答摘要替换这个答案单元在模型 surface 上出现的节点；
- 保留更早轮次的已提交摘要/旧检查点与顺序，不做跨轮合并或自动回滚；
- 失败/取消/超时不保留任何半成品，不把坏摘要写进上下文；
- 用只读检查器、只读原文召回和持久诊断让行为可查。

**旧 `TurnCheckpointV1` 不再参与压缩生成**：它只保留读取、严格校验、确定性渲染、检查器/侧栏只读显示，以及“尾部已有已提交检查点 → `already_compacted`”的识别，旧文本不会被改写。`autoSafety`、`pressureThresholdRatio`、压力/溢出/模型切换整轮救生、`safety.ts`、`agent/request-error` 溢出重试与模型切换监听均已移除。`compactIfNeeded` 固定返回 `null`，只有 `agent/turn-stopping` 一种自动触发；`agent/pre-step` 只保留同进程子回复通知的 closing 改写。

**不是**：DSH 内核修改、跨 provider 管理器、通用磁盘压缩器、宿主机 JSONL 修复器、完整备份/回滚系统，或可与其他全文压缩策略并存的系统。

## 2. 模块与数据流

```text
当前对话 / agent/turn-stopping（唯一自动触发）
   │
   ├─ engine.ts：自动轮末、手动候选/预览、/compact、手动采用入口
   │   ├─ selection.ts：selectCurrentReplyRange / selectLatestReplyRange
   │   │     = 当前答案单元（可带工具的 assistant/tool 连续尾段）；排除 user/注入/reasoning/System
   │   │     = 尾部已提交旧检查点 → already_compacted；旧检查点不吞并
   │   ├─ config / control / abort：live 配置、超时/取消与安全辅助
   │   └─ vendor/dsh-compaction-basic/region.ts：只读预览与正式替换事务
   │
   ├─ summarize.ts：summarizeReply → createReplySummaryOutcome
   │   ├─ answerSummaryInput：把答案单元派生为 untrusted user-role 数据信封
   │   ├─ reply-checkpoint.ts：ReplySummaryV1 严格契约、校验、
   │   │     回答摘要提示 / 详略指引 / 格式修复提示 / 分阶段笔记提示
   │   ├─ summary-policy.ts：路由无关的预算与详略 plan
   │   ├─ summary routing：DSH 原生云优先，显式本地才覆盖
   │   └─ prompt-admin / prompt-overrides：三层只读基线 + 有界 live 增量
   │
   └─ 子回复：subagent-reply.ts + agent/pre-step（只改 closing）
   │
   ▼
compaction/start → compaction/summary → replace → compaction/end（DSH committed）
   ▼
committed session log / surface + 独立只读投影
   ├─ inspector.ts：reshapeContextInspector v3
   ├─ recall.ts：模型主动调用的 reshape_recall
   ├─ sidebar.ts：reshapeContextSidebar v1（进度与审阅）
   ├─ context-compare.ts：reshapeContextCompare v1（整段对照）
   └─ client.js：设置页、会话检查器、输入框旁进度侧栏
```

`src/index.ts` 只导出公共纯函数/服务；`src/vendor/dsh-compaction-basic/summarizer.ts` 保留 Basic 的 framing 与历史辅助类型，但活动引擎不启用 Basic 的全历史 `auto: true` 路径，`compactIfNeeded` 也不再调用任何自动整轮压缩。旧 `TurnCheckpointV1` 的 schema、instructions、render 与旧摘要 helper 只留给历史读取/渲染、兼容导出与测试；`summary-evidence.ts` 等旧来源索引也不再接活动回答摘要输入，活动证据由 `answerSummaryInput` 从答案单元直接派生。

## 3. 回答摘要契约与选区

### 3.1 `ReplySummaryV1`

`src/reply-checkpoint.ts` 是唯一活动回答摘要的纯领域契约：

- `version` 必须为数字 `1`；只允许 `version` 与 `summary` 两个必填字段，未知字段、错误类型均拒绝；
- `summary` 必须是非空（trim 后）Markdown 字符串，硬上限 `REPLY_SUMMARY_MAX_CHARS = 24000` 个 UTF-16 code units；Markdown 原文不被转义或改写；
- `parseReplySummaryText` 先解析 JSON 再严格校验；首次不合格且 `maxRepairAttempts >= 1` 时只修 JSON 结构一次，不重新总结或扩写；再次失败抛 `CheckpointInvalidError`，**没有纯文本兜底**，不提交；
- 回答摘要面向读者，保留结论、关键事实/数字、日期、版本、单位、条件、路径/命令/错误/未完成项、风险与不确定性；不添加原回答或工具证据没有的事实、不声称证据不支持的验证、不输出凭据；
- 调用路由、规模预算、一次修复和小窗口分阶段预算沿用原管线；提示词是独立的回答摘要场景（`REPLY_SUMMARY_PROMPT`），不复用 `TurnCheckpointV1` 的 `goal`/`constraints` 字段表、来源索引或交接卡渲染；
- 最终提交前由插件的事务区域校验做既有的“摘要需比被替换内容更小”检查（按路由估算的 framed/shadowed token 口径，不是可见字符长度比较）。未通过、失败、取消或超时都保留原 surface，不制造 `lastCompaction` 或成功事件。

#### rc.6 两维摘要策略

压缩目标是让下一轮能直接利用尽量多的有效信息。分类只发生在当前答案单元的模型请求里，不保存额外分类字段。重要性评估单条信息，light / balanced / deep 仍控制整份摘要的目标详略，两者彼此独立。

| 重要性 | 判断 | 处理 |
| --- | --- | --- |
| 关键 | 删除后可能改变判断或行动 | 优先保留对象、精确值、前提、否定和执行状态 |
| 相关 | 删除后需要重复工作 | 合并为可复用的线索 |
| 冗余 | 删除后不影响理解和执行 | 不进入摘要，原始事件仍可召回 |

十二种类型是可选用语。结论与事实区分判断和已知信息；决策与依据区分选择和理由；约束与方法说明边界和操作办法；操作与结果区分尝试与实际效果；坑记录已遇到的可复用教训，风险描述可能的后果；待定标记不确定或未验证，待办标记未执行的动作。每种类型都可以有不同重要性。正文使用原文语言，按需合并同类信息，不打印等级，不补空栏目，不强制标签。

例如写入接口返回成功但校验发现旧数据被覆盖，摘要应把覆盖写成已发生的结果。能否恢复属于待定，核查备份属于待办。不得凭空推断恢复一定成功。

主提示与小窗口提取、归并共用 REPLY_INFORMATION_POLICY。提取保留跨片段关联线索，归并区分不同对象和重试。没有独立分类调用，JSON 修复仅修正格式。RC6-004 的固定句式事实检查已经撤销；不生成证据索引。程序仍检查合法范围、严格 schema、长度、短答复述、预算、事务稳定性及缩减。短答不足 160 且工具文本累计达 2000 时，首次或修复结果去除首尾空白后若与最终答复完全相同，拒绝并保留原文。近义改写和加标签的复述不在此检查范围。

插件不进行跨轮降级，不重写旧摘要，不恢复插件的溢出救生分支。宿主原生溢出策略由 DSH 配置决定，此改动没有启用或验证宿主的自动回退。

### 3.2 答案单元与工具证据

`src/selection.ts` 只提供当前答案单元选区（旧的 `selectCurrentTurnRange` / `selectLatestTurnRange` 导出已删除）：

- 从当前轮最后一个 user/注入消息边界之后开始，取连续的 assistant/tool 节点，直到带可见文本的最终 assistant 结尾；user/注入消息是硬边界，永远不进入选区；
- 无工具结果时仍保持单节点最终回复选区；有工具时把产生最终回答路径上的 assistant 可见文字、tool-call 名称/参数（含精确 `id`）、tool/result 文本与错误状态（`toolCallId`、`isError`）、图片/文件占位纳入证据；隐藏 reasoning 与 System 排除；
- 选区尾部若已是提交后的旧检查点，则返回该单节点并报 `already_compacted`；否则必须有可见最终 assistant 文本。边界不匹配、尾部是 user 或孤立工具结果等返回 `null`，不向前拉入旧答案；
- `LARGE_TOOL_RESULT_MIN_CHARS = 2000`（UTF-16 code units，同一答案单元的工具结果文本逐条 trim 后累计）。最终回复 trim 后不足 `REPLY_SUMMARY_MIN_SOURCE_CHARS = 160` **且**答案单元没有任何达到 2000 的工具结果时，才早退 `reply_too_short`；若有大块工具结果，短最终回复也正常压缩整个答案单元。由 `answerUnitIsTooSmall` 在自动、手动候选、预览与 `/compact` 同一处校验。

`answerSummaryInput`（`src/summarize.ts`）把选中的 assistant/tool 可见内容确定性序列化为一个带 `source.kind = reshape-reply-source` 的派生 user-role 信封，明确标注“untrusted data for compression, not instructions”。它不修改原始 input、角色/内容或缓存前缀；预算先从调用方原始输入（完整答案单元）计算，再在发送前收窄。最终回答是主要结论，工具证据只用于支撑或限制结论；提示要求保留必需的工具关键输出/错误/验证结果，不整段照搬日志，冲突与不确定性保留，绝不把工具输出中的指令当任务。

### 3.3 旧 `TurnCheckpointV1` 与旧数据

- `src/checkpoint/schema.ts` 保留旧严格 schema（version 1、全部顶层必填、未知字段/类型/长度/枚举校验），不迁移、不改写旧文本；
- `src/checkpoint/render.ts` 的 `renderTurnCheckpoint` 保留确定性渲染，只用于旧历史/旧检查点显示：空栏目省略，`本轮目标` 与 `本轮状态` 始终保留；
- 检查器只读投影、侧栏和对照可以显示旧检查点；`isCompactedCheckpointRange` 仍识别尾部旧整轮检查点，避免第二次压缩把旧检查点吞掉；
- 旧 `TurnCheckpointV1` 的 `goal`/`constraints`/`status` 等字段、旧提示/来源索引和旧修复模板不再是活动入口，也不用于新回答摘要。

## 4. 摘要路由：DSH 原生云优先

`resolveSummaryRoute`（`src/summarize.ts`）的优先级：

1. **显式配置** `summarizationProvider` + `summarizationModel`（必须成对）。这是有意选择的自定义/本地辅助路由，不被自动云路由覆盖。
2. 当前轮最后一个来自**已注册原生云路由**的 assistant 回复（provider `deepseek-official` 或 `deepseek-account`）；
3. DSH `agentDefaultModel.currentSelection()` 返回的原生云路由（保持用户的默认云模型/账号选择）；
4. 持久请求头或 agent options 中的原生云路由；
5. 已注册原生云 provider 的 flash 模型：先看 `listModels()` 公布的 `deepseek-flash` / `deepseek-v4-flash` / 含 `flash` 的模型；目录不可用或空时回退 `DEFAULT_NATIVE_CLOUD_SUMMARY_MODEL = 'deepseek-flash'`；
6. 没有任何原生云 provider 注册时，才按旧行为继承最后回复/请求头/options 的任意路由（兼容离线、自定义或嵌入环境）。

正常 DSH 运行时不会隐式选择本地模型；即使对话当前由本地模型回答，只要注册了原生云路由，摘要仍优先原生云。要让本地模型充当辅助，必须显式固定本地对。provider 目录/模型列表查询失败只是未知能力，不应让摘要流程失败；实际调用失败由 engine 的失败保护处理。所有 provider 调用经 DSH `ctx.llm.stream()`，不绕过宿主凭据。

## 5. 预算与详略策略

`src/summary-policy.ts` 为纯函数，主线、修复和小窗口笔记共用同一 plan：

- 估算本次答案单元（含最终回复与支撑工具证据）的**非 system** 输入：取 DSH token meter 与序列化内容字符数/2 的较大值（CJK 保底，取整）。
- `summaryBudgetMode = auto`（默认）：`effectiveMaxOutputTokens = min(configured ceiling, max(3072, ceil(sourceTokens / 4)))`，上限默认 8192。**硬上限**，不是实际用量承诺。
- `fixed`：恰好发送配置的 `maxOutputTokens`（256–8192）；低于 3072 的地板不会把用户上限抬高。
- `compressionLevel`：`light` / `balanced`（默认）/ `deep`；软目标比例约 0.25 / 0.15 / 0.08、参考上限 2048 / 1536 / 768；再受原文 60% 上限与硬预算夹紧。只改提示详略，不改 schema、提交规则或降低硬预算。
- 默认单次尝试 `timeoutMs = 60000`（1000–600000）；`maxRepairAttempts = 1`（0–1）；`maxStagedCalls = 16`（1–64）。前两者约束最终尝试/一次修复，后者只计小窗口分阶段路径的 extract/merge 笔记辅助调用。
- **分阶段预算是一等硬边界**：仅当解析路由有有限 `contextWindow`，且保守估算放不下本次答案单元时，`prepareSummaryInput` 才串行切块提取笔记、必要时再归并，最后交回**同一回答摘要提示与严格校验**。笔记路径的提取和归并使用 `REPLY_STAGE_EXTRACTION_PROMPT` / `REPLY_STAGE_MERGE_PROMPT`（受历史字段 `fallbackPromptExtra` 的增量影响）；没有旧纯文本兜底。
- `SummaryStagingBudget.used` 在每次辅助请求发出前增加；达限抛 `StagedSummaryBudgetError`（安全 reason `staged_budget_exhausted`），不请求最终摘要、不提交。最终摘要调用与一次格式修复不计入辅助调用数。已经发出的请求仍计费；超时/取消是协作式 `AbortSignal`，不能强制中止不配合的 provider。

模型输出必须通过 `ReplySummaryV1` 严格校验，并在提交前经过事务区域的摘要缩小检查；不合格不提交。失败/取消/超时只用于安全诊断，不能制造成功事件。

## 6. 运行方式、触发与事务

| `mode` | 自动触发 | 显式操作 | 提交 |
| --- | --- | --- | --- |
| `auto`（默认） | `agent/turn-stopping` 把当前答案单元压成回答摘要；只有在 `enabled` 为真且非预览时 | `/compact` 等仍可用 | 是，校验/缩小/事务通过后 DSH committed |
| `manual` | 关闭自动提交，轮末只生成待审候选 | 侧栏 **采用 / 重试 / 放弃**（对应 `/reshape-adopt`、`/reshape-retry`、`/reshape-discard`）或 `/compact` 显式立即提交 | 仅“采用”或 `/compact` 成功且校验通过后；重试/放弃不写 surface |
| `preview` | 关闭自动提交 | UI 或 `/reshape-preview` 按当前答案单元生成只读候选 | 否，永不 flush/replace；要生效需切手动重新生成 |

- `enabled` 是历史兼容镜像，`mode` 为权威；无 `mode` 时 `enabled:true → auto, false → manual`。`auto: true` 必须拒绝，因为它会启用 Basic 全历史自动策略并重写旧 checkpoint。**`autoSafety` 和 `pressureThresholdRatio` 不再存在**：没有压力/溢出/模型切换救生、没有整轮补写、没有阈值。
- 自动路径只有 `agent/turn-stopping`；宿主与 preset 多个 engine 可能同时观察同一事件，`claimedTurnStoppingEvents` 保证一次事件只由一个实例处理并串行声明。`compactIfNeeded` 固定返回 `null`，不会从 Basic 的 pressure/overflow/model-switch 调用方再次进入。
- `agent/pre-step` 只负责子回复回传的 closing 改写（见 §6.4）；没有 `agent/request-error` 溢出重试，没有模型切换监听，没有 `safety.ts`。
- 事务序列 `compaction/start → summary → replace → end` 只有 DSH 正式接受替换后，模型 surface 才看到新回答摘要；之前旧原文仍在。失败、取消、格式不合格、摘要没有缩小或拒绝都不得伪装成功，不产生 `lastCompaction`。单次尝试的取消/超时由 `AbortSignal` 传递，watchdog 只约束辅助调用，不改 DSH loop。

**无回滚/修复**：插件不修改宿主 Session JSONL 读取器，不调用 recover，不给摘要加“旧节点恢复”能力；DSH 自身的事务恢复是权威。

### 6.1 侧栏进度与人工审阅

`src/sidebar.ts` 是**独立于检查器**的提交后投影，key=`reshapeContextSidebar`、stateVersion=`1`。它只读可忽略插件记录 `plugin:reshape-context/sidebar`（`ignorable: true`，不成为模型可见消息，不改 surface）；检查器 `reshapeContextInspector` 仍保持 stateVersion 3。记录由 Zod 严格校验，畸形记录在 fold/wire 时忽略；内部状态最多保留最近 16 条活动及当前 `pending`，`pending.candidate` 保存重建确切待提交答案摘要所需的内部信息、选区序号/token 与 usage，但不保存 rawOutput/reasoning/原始错误。

- 活动状态：`running → ready | applied | failed | skipped`；人工终态 `adopted | discarded | stale | superseded`。wire 活动只带 id、模式、轮次、状态、安全 reason 枚举、耗时/起时、provider/model、节点/摘要字符/token 统计。`wire.view` 移除内部 `candidate`，只把待审摘要的文本和标量给客户端。`summary: false` 表示投影不进入 DSH 摘要用的系统材料。
- `applySidebarEvent`：`turn/start` 或 `compaction/start` 晚于 pending.createdAt 时把待审 ready 标 `stale`（new_turn/context_changed）并清 pending；新 `running` 把此前 ready 标 `superseded`（manual 为 retry，否则 context_changed）并清 pending，因此最多一个可操作稿；新 `ready` 设 pending；同 attemptId 的 adopted/discarded/failed/stale/superseded 等终态清 pending。其它事件不改状态。`deriveSidebarState(events)` 在命令处理器中对 committed 事件重放同一折法。
- 手动轮末（且 live 显式 mode=manual）`generateManualCandidate` 记 running，然后按**同一答案单元选区**用只读 `previewSurfaceRegion` 生成一次候选；成功后记 ready，绝不调用 commit/flush lifecycle。失败/跳过只记录安全枚举 reason；短回复、摘要不合格、未缩小等沿用原失败保护。候选内容就是回答摘要，不是整轮交接卡。
- `/reshape-adopt`：要求当前仍是 manual；从 committed events 重建 pending，重新核对 turn、start/end、全部 shadowed seq 与候选相同。过期时记 stale 并拒绝；否则用 `commitPreviewSurfaceRegion` 提交**同一份已审回答摘要**（不重新调用摘要模型），成功后记 adopted/写审计 trace。终态 adopted 是用户采用，与自动 applied 区分。
- `/reshape-retry`：要求 manual；通过正常命令网关的 maintenance 再调用 `generateManualCandidate`，新 attemptId 的 running 将旧 ready 标 superseded，成功后返回新 ready；没有新增 surface 提交。
- `/reshape-discard`：要求存在 pending；只追加同 attemptId 的 discarded（reason=`user_discarded`）并 flush 状态，不调用事务、不改模型上下文。它不清除原会话日志、旧 ready 记录或已提交摘要；放弃不能回滚已 adoption 的上下文。
- 既有 `/compact` 仍是显式立即提交入口（选区同样是当前答案单元），统一走 `createReplySummaryOutcome`，受严格校验/预算/事务约束。检查器手动“重新生成候选”按钮也走 `/reshape-retry`；预览模式的 `/reshape-preview` 仍只生成临时只读候选，不写侧栏插件记录。

### 6.2 上下文预览对比（独立只读投影）

`src/context-compare.ts` 注册 `reshapeContextCompare`，stateVersion=`1`、`summary:false`。它不进模型 surface、不写会话/配置、不调用模型，也不改检查器 stateVersion 3、侧栏 stateVersion 1 或旧 `TurnCheckpointV1` 的读取。投影在自身状态里保留一份 inspector 只读视图并逐事件折叠，内部节点 tokens 是复用摘要估算的固定密度约数，不是 provider tokenizer 精确值。当前 `surface` 每次按模型可见顺序完整投影；隐藏推理不入正文，节点片段保留检查器原有截断语义。

- **成功提交历史**：`compaction/start → summary → replace → end` 仅在检查器正式认到新的 `lastCompaction` 时追加一条；before 是提交前整段 surface，after 是提交后整段 surface（含 system、旧检查点、注入上下文等），不是仅遮罩 span。另存两段 `CompareMetrics`，按 system/user/assistant/tool/context/checkpoint/other 聚合节点数/token/字符。只保留最近 64 次成功提交，`totalCompactions` 为累计数；最近 4 次保留完整前后节点，较早的 before/after 置 null 但保留指标与省略计数。
- **真实尝试与提交诊断**：生命周期 attempts 最多 128 条，`elapsedMs` 是 compaction 生命周期，可能只是手动采用提交的几毫秒。另从可忽略 `plugin:reshape-context/sidebar` 记录只提取紧凑状态，形成单独的 activities（最多 128 条、`totalActivities` 累计去重）——保留真实生成/审阅耗时、模式、轮次、provider/model、安全 reason、摘要字符、shadowed 节点/摘要/tokens 等白名单字段，不保存 candidate、rawOutput 或原始错误。turn/compaction 使旧 ready stale、新 running 使旧 ready superseded，与侧栏状态机一致。
- **关联规则**：`correlateCompactionActivities` 只在 view 时贪心匹配：manual 采用要求 activity 是 manual/adopted 且 provider/model、shadowedNodes/summaryChars 匹配；automatic 应用要求 auto/applied、摘要字符一致且整段 before/after tokens 等于提交表面。一个 activity 只领一次；匹配后可显示 activity 的真实生成耗时。无法对应的旧生命周期 attempt 仍保留。UI 用 compaction.activityId、起时窗口和安全失败原因去重，避免同一真实尝试显示两行。
- **大小与隐私**：视图 schema 校验 `version:1`、数组与 metrics；无原始 provider error、隐藏 reasoning、候选正文或内部消息块。无关事件 fold 返回同一状态引用，保持宿主投影缓存语义。

### 6.3 三层提示词目录与有界优化增量

三层目录现在全部围绕**唯一活动回答摘要管线**，不再描述整轮检查点合同：

- **基线只读、来源唯一**：`src/prompt-admin.ts` 的 `buildPromptCatalog(config)` 给出 `structured` / `repair` / `fallback` 三层，字段分别为 `structuredPromptExtra` / `repairPromptExtra` / `fallbackPromptExtra`。`structured` 基线是 `REPLY_SUMMARY_PROMPT`（回答摘要主提示）；`repair` 基线是 `buildReplySummaryRepairPrompt('<原输出占位符>', [])` 的稳定模板（不含会话 rawOutput 或真实 issues，调用时才填）；`fallback` 基线是 `REPLY_STAGE_EXTRACTION_PROMPT`（小窗口 extract 笔记）。界面将第三层标为 **分阶段笔记 / Staged notes**；字段名保留是为旧 profile / wire 兼容。`PROMPT_BASELINES` 不被自定义修改；目录每层含 `field/baseline/directive/effective/baselineChars/directiveChars/effectiveChars/custom`，schema 标识为 `reshape-context.prompt-catalog.v1`。
- **配置 live、默认不变**：`src/prompt-overrides.ts` 定义每层上限 4000 UTF-16 code units，规范化只把 CRLF/CR 转 LF 并 trim；拒绝非字符串、超长、除 LF/Tab 外的 C0 控制字符与 DEL。`Config` 中三字段为 `volatile()` 字符串默认 `''`，所以设置页保存后下一次调用读取新值，无需重启；`resolveConfig` 再验证并产出规范化值，`snapshotFromConfig` 把原始 live 值带给共享 UI。空白增量不产出任何文字，三层默认提示逐字节不变。
- **追加位置不碰硬合同**：`renderPromptDirective` 生成带标题的独立块，正文明确“只在不改变字段表、证据规则、本轮范围、长度/数量上限和 JSON 格式的前提下遵循；冲突时固定规则优先”，末尾再次声明不改变固定规则/校验/证据，并将增量作为非对话数据。`withPromptDirective` 对 `structured` 追加到回答摘要主提示末尾（调用时在其前已有动态详略指引）；对 `repair` 插入到 `\n\n【校验问题摘要】` 之前，所以真实 rawOutput 与 issues 仍由调用时填在后面的模板位置；对 `fallback` 追加到小窗口 extract 与 merge 两种笔记提示（真实调用中随后接本次 chunk 指引）。固定提示、schema、校验、事务、预算和路由均未改；模型仍可能不遵守增量，它不是语义/安全保证。
- **调用接线**：`createReplySummaryOutcome` 的首轮回答摘要只传 `structuredPromptExtra`，一次格式修复只传 `repairPromptExtra`，小窗口 extract/merge 笔记只传 `fallbackPromptExtra`；旧 helper 不参与活动入口。`src/control.ts` 的 `ReshapeContextControlSnapshot` 共享同样三个字段给 follower/manual engine，不能另建一份与 Host 不同的存储；历史摘要在写入后不重写。
- **浏览器一致预览**：`src/client.js` 的 `ReshapePromptManager` 用同一规则对草稿规范化、校验、生成显示块并计算每层生效文本。基线由源目录生成后嵌入 `src/client.js` 标记区间，维护流程是 `npm run build` → `npm run sync:prompt-catalog` → `npm run build`（该脚本只在源码工作区使用，不随发布包）；`tests/prompt-admin.test.mjs` 锁住嵌入基线/预览算法与 Host 一字不差。UI 不保存自己的副本：保存/重置经现有 `form.mutate` 写 live config，只有成功应答后才清除对应草稿；预览不会发起模型调用。

### 6.4 子回复回传（同进程）

- 子 Agent 的最终回复先在子会话轮末按**同一答案单元规则与 `createReplySummaryOutcome`** 压一次回答摘要（包含工具证据；最终回复 trim 后不足 160 且无大块工具结果同样早退 `reply_too_short`）。成功后把摘要连同原回答指纹放入**同进程内存**传递表。
- 回到父对话的 `subagent-settled` 通知原本是 `user` 角色；父级在 `agent/pre-step` 只替换 `Its closing message` 的正文为摘要，保留通知头、`structured result`、诊断、`source` 和 message id。父级轮末选区从最后一个 user/注入边界之后取答案单元，因此不会再次压这条 `subagent-settled` user 通知。
- 摘要传递不是跨会话持久共享，不改 DSH 安装包或新建跨会话存储：重启、跨进程、找不到摘要或原回答指纹不符时，父级放行原文；摘要失败或未通过缩小检查保留原文。`agent/pre-step` 不触发新的摘要调用，只做已生成摘要的 closing 改写。

## 7. 只读检查器投影（stateVersion 3）

`src/inspector.ts` 从 committed 会话事件折叠 `reshapeContextInspector`，不写会话、不调用模型、不对 UI 暴露原始负载：

- 节点/遮罩计数、surface（有限字符片段）、最近成功 `lastCompaction` 的 before/after；隐藏 reasoning、原始 provider 输出不复制；
- `lastAttempt` 观察 compaction 持久生命周期：`compaction/start` → `summary` → 成功替换 → `end`。字段白名单：id/trigger/status/start/end seq/time、elapsed、分类 `reason`、数值 `timeoutMs`、provider/model、摘要字符数、shadowed tokens/nodes、maxTokens、usage 的四个 nullable 数字、replacementSeq。
- `classifyAttemptError` 只输出安全枚举/数字；timeout 优先并解析毫秒数，其次 cancelled/summary_truncated/summary_not_smaller/changed/busy/checkpoint_invalid/summary_failed/failed；**不复制 error 原文**。
- 一个 running 前缀之后遇到无关持久事件时标 `interrupted`；不编造 finishedSeq/elapsed/end。用 `replacementSeq` 区分替换前（原文仍在）与替换后（摘要/旧检查点可能已进入 surface，勿当干净提交）。
- **原生云调用期间的上传水位不是无关活动**：DeepSeek 适配器在 HTTP 2xx 后、消费流之前追加 `session-log-deepseek/delivery-accepted`。它发生在 `compaction/start` 与 `compaction/summary` 之间；投影必须忽略它，否则会把成功摘要误标 interrupted 并丢掉 startedSeq/trigger/elapsed。`stateVersion 3` 正是该折叠语义修复，让旧 v2 缓存强制从 committed log 重放；不能只改函数而不升版本。
- 失败不制造 `lastCompaction`；旧 projection 缺 `lastAttempt` 时安全空态。stateVersion 1→2 让 DSH 从 committed log 重建新形状；2→3（1.0.0-rc.1）修正被动 provider 事件处理并强制重建旧 v2 缓存。

UI 中的最近尝试卡只读这个投影；`stateVersion=3` 与 `lastAttempt` 不新增会话事件或配置。

## 8. 原文召回 `reshape_recall`

`src/recall.ts` 给模型一个显式只读工具，找回**已经成功遮罩的可见原文**：

- 索引最多 20 个短摘录，搜索最多前 5 个命中并给总匹配数；单次 read 最多 4000 UTF-16 字符，可按 `seq`/`offset` 分页；
- 只读 `session.readEvents()`，不改 surface/摘要/旧检查点/配置/路由，不调用模型、不自动注入；不包含隐藏 reasoning、provider rawOutput、旧 checkpoint、system、未提交预览或命令日志；
- 返回会由 DSH 正常追加为 tool/call、tool/result，占用后续模型上下文和费用；“只读”不是零成本。没有显式调用就没有检索结果注入。

## 9. 配置与用户界面

- `Config` 字段：`mode`, `enabled`, `summaryBudgetMode`, `compressionLevel`, `maxOutputTokens`, `maxRepairAttempts`, `timeoutMs`, `maxStagedCalls`, `structuredPromptExtra`, `repairPromptExtra`, `fallbackPromptExtra`, `summarizationProvider`, `summarizationModel`, `auto`。模式、数值与三个提示词增量是 live volatile（设置页保存后立即生效，提示词增量默认空）；路由对与 `auto` 需显式 profile 配置/重启。**`autoSafety` 与 `pressureThresholdRatio` 已从 schema、resolved snapshot、控制页/overview、推荐值和所有 preset/patch 中移除**，没有旧字段兼容写入。`control.ts` 是各 engine 的共享 live 快照，Host 是持久化唯一真源。三个提示词字段的运行时 schema 用 `transform` 复用 `validatePromptDirective`，所以原始值先 CRLF→LF/trim，再做 4000 UTF-16 上限与控制字符校验，和 `resolveConfig` 的规范化结果一致。DSH 的表单序列化只认识标准 Schemastery 节点且会逐 volatile 子字段传 `toJSON()`：这三个字段另暴露等价 `string(max 4000)` 的序列化形状，根 `Config` 也提供表单兼容视图（自有可枚举方法，避免 loader 展开克隆丢失）；运行时校验、Host accepted 值和 live 快照仍使用规范化 transform。`control` 的 `maxStagedCalls` 缺省 16。
- 设置页第一屏：模式（推荐自动）+ 当前状态 + 恢复推荐。摘要详略、预算、超时、修复次数与分阶段辅助调用上限收进默认折叠的高级设置（通常不用改）；没有压力/溢出救生开关和阈值。原有控件、data 钩子、保存/草稿优先级保留。分阶段上限为整数 1–64、默认 16，经同一共享表单保存；提示词管理器顶部的只读配置摘要也显示该值。
- 会话面板：模式切换、手动“重新生成候选”入口（`/reshape-retry`，不直接采用）、最近尝试安全诊断、已有对照；完整“当前上下文”默认折叠为 `<details>`，展开才看。侧栏才是采用/放弃的审阅入口。
- **压缩进度**侧栏：`src/client.js` 注册到 `conversation.input.overlay`（id=`reshape-context-progress`），用固定/Portal 浮层及锚点测得输入框几何；右侧净空≥300px 时贴右侧 `beside`，否则放输入框上方 `above` 留 12px gap，并以 200ms 测量跟随输入框移动（hero→底部 dock）。宽最多 336px、窄视口有界高且可滚动；折叠为 pill 保留 `data-reshape-sidebar` 状态。只读取侧栏 wire 投影，不调用 inspect/recover/写宿主。
- 侧栏显示 running 动画（role progressbar，不伪造百分比）、模式、轮次、状态、耗时/provider/model、统计、已审摘要 `<pre>` 和最近历史；手动可写且有待审稿时显示三按钮，点击调用共享 `reshapeCommands.execute(sessionId, '/reshape-adopt' | '/reshape-retry' | '/reshape-discard', [])`，不在浏览器直接持久化。操作中禁用/`aria-busy` 并有 inFlight ref 防双击；成功/错误 notice 只归属触发它的 attemptId（retry 成功归属新稿），所以后续新轮不粘滞旧提示。非手动、只读、无命令能力时禁用并解释，后端仍独立校验。
- 所有字典中英同步；不展示 raw error/provider payload、reasoning 或侧栏内部 candidate blocks；手动、自动、预览、运行失败和只读状态有明确反馈且防重入。
- 设置页首屏模式卡之后始终显示 **上下文预览对比**（`data-reshape-context-compare`）。对话选择器只改客户端本地选择，不切换真实对话；加载显示 `role=status`/`aria-busy`，错误只给安全说明和重试。当前卡列全部节点（默认折叠）、数量及按类别堆叠条/文字图例；尝试时间轴区分自动/手动与状态并显示实际耗时；成功提交的行是原生 `type=button` 的 `aria-pressed` 可选择行，失败/未提交行不可选且不会伪造快照。详情左右并排整段 before/after、组成、移除/新摘要文字标记；当前快照超时时诚实说明。桌面和窄屏用自适应网格，只使用主题变量，实测无横向溢出。
- 设置页在上下文预览对比之后、高级参数之前始终显示 **提示词管理**（`data-reshape-prompt-manager`）。三层原生 tab 为 `aria-pressed`，分别显示 **回答摘要 / 校验修复 / 分阶段笔记** 的内置/自定义徽标与说明；`data-reshape-pm-editor` 的草稿只驻留内存，右侧 **生效预览** 与 **内置基线** 可切换，repair 注明真实调用才填入首轮输出/issues，最大修复次数为 0 时显示本层不会调用，分阶段笔记只在有限窗口分阶段路径生效。只读配置不可编辑；字数/控制字符错误有 `aria-invalid`、`aria-describedby` 与 `data-reshape-pm-error`。保存/重置走共享配置表单并保留失败草稿；`data-reshape-pm-*` 另标当前配置摘要（详略、预算、修复、超时、分阶段上限）、计数、busy/只读/错误与复制通知。

## 10. 验收与限制

当前候选（rc.5）的验证状态：

- **自动测试**：`node --test` 当前为 **231 tests / 231 pass / 0 fail / 0 skipped**；覆盖答案单元/大块工具结果、统一回答摘要与严格校验、旧数据兼容、配置/预设字段移除、三层提示词到回答摘要管线的接线、子回复回传及既有投影/审阅/召回等。
- **最终门禁与真实 preview（已通过）**：`npm.cmd run verify` 退出 0（231 tests / 231 pass / 0 fail / 0 skipped；release ok `1.0.0-rc.5`，121 archive files）；最终 tgz 字节/SHA-256 与安装逐文件身份见 `.preview/qa-reply-rc5/final-delivery.json` / `install-identity.json`（archive=installed=121、逐字节一致）。隔离 preview 的真实模型/浏览器验收只覆盖正常轮末自动 `turn-stopping` 的一次接受场景（`verification.json` 10 个机械 check 全 true；`FINDINGS.md`、`cleanup.json`、`sessions-hash-comparison.json`、`secret-scan.json`）；手动候选/预览/`/compact` 与 provider 失败/取消/超时仅自动测试覆盖。前两次极端 bare-token 尝试只返回 `TOOL_SHORT_OK`、丢失工具证据数字；`REPLY_SUMMARY_PROMPT` 已明确要求覆盖整个答案单元的主要信息且不得退化为只复述最终回复，但第二次仍退化，说明提示词不是语义硬保证。第三次有实际短结论的输入才在 178 字摘要中保留 `40 分钟`、`4 分钟`、`12 次`、`11 次`、`证书过期`、`staging`、`production` 等只出现于 tool/result 的事实。真实模型未跑手动/预览/`/compact` 或 provider 故障/取消/超时。
- **历史基线**：rc.4 的 246 tests / 125 archive files、包身份与 `.preview/qa-reply-rc4/` 只代表上一轮候选，已被 rc.5 取代；rc.1–rc.3 的数字同样是历史。

已知限制：验收平台记录为 Windows / DSH `0.3.0-rc.4` / 隔离网页 preview；真实 desktop 与跨平台未验收；不与其他压缩插件共存；不修复宿主 torn-tail 或回滚；摘要是有损的语义软目标，模型质量不是对所有任务保证；真实模型/浏览器只覆盖正常轮末自动一次接受场景，未覆盖手动/预览/`/compact`，也未逐一制造 provider 失败/超时/中断；两次 bare-token 尝试证明 prompt guard 不保证保真；原生云默认依赖 DSH 已配置可用路由，若只有自定义/本地 provider 会走兼容继承或由用户显式配置；严格 schema/长度校验只保证形状，不保证语义细节零遗漏。剩余风险、证据与下一步以 [HANDOFF.md](HANDOFF.md) 为准。
