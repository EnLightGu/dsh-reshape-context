# 协作开发指南

> 1.0.0-rc.6 · 公开试用版。

目标：一个熟悉 JavaScript/TypeScript 的开发者或新 AI 会话，读完这一页就能定位代码、做出小改动、运行正确验证，并知道哪些不变量不能碰。

## 环境与最短命令

- Windows（当前验收平台；源码是 Node ESM + TS，无平台专用运行时依赖）。
- Node.js `>=22.18.0`、npm；依赖已锁在 `package-lock.json`。
- 当前 DSH 兼容范围 `0.3.0-rc.4`；与真实 DSH 行为有关时先加载 `dsh-doc` 文档。
- 当前插件版本 `1.0.0-rc.5`（2026-12-21，开发候选，未发布）。

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd run build
node --test tests/reply-selection.test.mjs tests/reply-summary.test.mjs tests/unified-compression.test.mjs
node --test tests/prompt-admin.test.mjs tests/summarize.test.mjs tests/client-bundle.test.mjs
node --test tests/context-compare.test.mjs tests/sidebar-review.test.mjs tests/inspector.test.mjs
npm.cmd test                                                    # 先 build 再跑全部 tests/*.test.*
npm.cmd run pack
npm.cmd run verify                                              # typecheck → test → pack → 发布产物检查
```

`npm run verify` 会清理并重建 `lib/`，生成 `dist/dsh-reshape-context-<version>.tgz`，再由 `scripts/verify-release.mjs` 检查 lockfile 版本、客户端拷贝、文档版本、归档必须项和允许路径。不要只跑 `npm test` 就把包交付。

rc.5 最终验证已通过（2026-12-21）：`npm.cmd run verify` 退出 0，**231 tests / 231 pass / 0 fail / 0 skipped**，release ok `1.0.0-rc.5`，**121 archive files**。最终 tgz 字节/SHA-256 与重装身份见 `.preview/qa-reply-rc5/final-delivery.json` / `install-identity.json`（archive=installed=121，逐字节一致；文档不要写死会随文档内容变化的字节/哈希）。隔离 preview 的真实模型/浏览器验收只覆盖正常轮末自动 `turn-stopping` 的一次接受场景（`verification.json` 10 个机械 check 全 true；`FINDINGS.md`、`cleanup.json` 等证据），手动候选/预览/`/compact` 与 provider 失败/取消/超时仅自动测试覆盖。前两次极端 bare-token 输入只复述 `TOOL_SHORT_OK`、丢失工具证据数字；`REPLY_SUMMARY_PROMPT` 已加强（覆盖整个答案单元主要信息，不得退化为只复述最终回复），第二次仍退化，说明提示词不是语义硬保证；详情与提示断言见 HANDOFF、FINDINGS 与 `tests/reply-summary.test.mjs`。不要把 rc.4 的 246/125 或 `.preview/qa-reply-rc4/` 当作 rc.5 结果。

## 源码地图（从小处开始）

| 文件 | 职责 | 常见改动 |
| --- | --- | --- |
| `src/index.ts` | 插件默认导出与公共 API | 导出新的纯函数必须同步 `lib` 构建；旧检查点 helper 仍导出，但不属于活动入口 |
| `src/engine.ts` | DSH compaction engine：统一回答摘要入口、答案单元事务、手动候选/审阅、子回复接线 | 最危险文件；只有 `agent/turn-stopping` 自动触发，`compactIfNeeded` 固定返回 `null`；不要恢复救生/整轮/旧选区 |
| `src/selection.ts` | 唯一活动选区 `selectCurrentReplyRange` / `selectLatestReplyRange`、`LARGE_TOOL_RESULT_MIN_CHARS`、旧检查点尾部识别 | 答案单元是最后一个 user/注入边界后的 assistant/tool 连续尾段；旧 `selectCurrentTurnRange` / `selectLatestTurnRange` 导出已删除，不要恢复 |
| `src/reply-checkpoint.ts` | 唯一活动契约 `ReplySummaryV1`、严格校验、回答摘要提示/详略/修复/分阶段笔记提示 | 只服务回答摘要；不复用旧 `TurnCheckpointV1` 的字段表或会话上下文；保留硬上限与 JSON 合同 |
| `src/config.ts` | 配置 schema/default/resolve/volatile，当前字段见 §硬边界 | 改字段要同步 `control.ts`、客户端 `FIELD_SPECS`、推荐值和测试；`autoSafety` / `pressureThresholdRatio` 已删除，不要复活；提示词字段运行时用 transform 先规范化再限长，同时保留表单 `toJSON` 标准 string 视图与根 Config 兼容序列化 |
| `src/summarize.ts` | 路由、LLM 调用、`createReplySummaryOutcome`、回答摘要输入派生、小窗口分阶段笔记、用量与预算观察 | `summarizeReply` 只走回答摘要；答案单元证据由 `answerSummaryInput` 从 assistant/tool 可见内容派生；没有纯文本兜底；路由策略与输出投影见测试 |
| `src/summary-policy.ts` | 纯预算/详略策略和 prompt 软目标 | 按本次答案单元原文估算；改公式先补表驱动测试；不降低硬预算保真 |
| `src/prompt-overrides.ts` | 三层优化增量的规范化、4000 上限/控制字符校验、固定规则优先追加块与安全插入点 | 不能改成替换硬合同；空值必须跟基线逐字节一致；Host/客户端算法保持相同 |
| `src/prompt-admin.ts` | 三层 `PROMPT_BASELINES`、`buildPromptCatalog(config)` | structured=回答摘要主提示，repair=回答修复模板，fallback=分阶段提取提示；改基线后同步客户端嵌入并跑 `tests/prompt-admin.test.mjs` |
| `src/subagent-reply.ts` | 子回复摘要的同进程内存传递表与 `subagent-settled` closing 改写 | 只保留摘要/指纹/长度；指纹/长度校验通过才替换，保留通知头/结构化结果/诊断/`source`；表有界且不持久化 |
| `src/sidebar.ts` | 独立侧栏进度/审阅投影 `reshapeContextSidebar` v1；忽略插件记录 fold/wire | 待审稿持久化、历史/状态机、wire 去内部候选；不改检查器或 surface；候选是回答摘要，不是旧检查点 |
| `src/context-compare.ts` | 独立只读整段上下文对照投影 `reshapeContextCompare` v1：当前 surface、成功提交的整段 before/after、尝试活动 | 完整快照最近4/压缩64/attempts与activities各128；保住约 token、关联与隐私边界；同步 `tests/context-compare.test.mjs` |
| `src/inspector.ts` | 只读 `reshapeContextInspector` 投影 stateVersion 3 | 事件折叠、白名单诊断、忽略被动交付水位；不写会话 |
| `src/recall.ts` | 只读 `reshape_recall` 工具、索引/搜索/分页 | 只取已遮罩的可见原文；不加自动注入 |
| `src/control.ts` | 设置页的共享 live 配置快照/写入面 | UI 不直接持久化，Host 是唯一真源；同步移除的旧字段 |
| `src/abort.ts` | 超时、取消与安全辅助 | 只作用于单次尝试 |
| `src/checkpoint/*` | 旧 `TurnCheckpointV1` 严格 schema、instructions、render（历史读取/渲染） | 不接活动入口；不要顺手改旧 schema/改写旧文本；相关回归在 `tests/checkpoint.test.ts` |
| `src/summary-evidence.ts`、`src/summary-grounding.ts`、`src/diagnostics.ts` | 旧 helper 的来源/grounding 支持与安全诊断 | 活动回答摘要输入不调用旧来源索引；改动诊断时保持白名单分类与现有测试 |
| `src/client.js` | 无 JSX 的客户端 bundle：设置页/检查器/输入框旁侧栏/提示词管理 | 字典中英同步；改 UI 先看 `tests/client-bundle.test.mjs`；没有救生阈值控件 |
| `src/vendor/dsh-compaction-basic/summarizer.ts`、`region.ts` | 受控 vendored framing、只读预览/事务区域与历史辅助类型 | 不要误改上游 Basic 自动策略；活动事务复用 region，不启用全历史自动路径 |
| `scripts/generate-preset-patches.mjs` | 从 DSH 模板生成兼容 preset 补丁 | 升级 DSH 后重新生成 + `tests/preset-patches.test.mjs`；preset 不应写已删配置 |
| `scripts/verify-release.mjs` | 发布包门禁 | 改 `package.json#files` 时同步允许列表和测试 |
| `tests/*.test.*` | 纯领域/引擎/客户端 bundle 测试 | 优先加行为断言，不加仅快照文案的无意义用例 |

更详细数据流、状态机、失败/提交契约见 [DESIGN.md](../DESIGN.md)。

## 修改前必须知道的硬边界

1. **唯一契约、唯一活动入口**：所有活动压缩只输出 `ReplySummaryV1 {version:1, summary}`，由 `createReplySummaryOutcome` 生成；正常轮末 `agent/turn-stopping`、手动候选生成、预览、手动 `/compact` 都走它。手动“采用”只提交审核过的既有候选，不重新调用摘要模型。`compactIfNeeded` 固定返回 `null`；没有压力/溢出/模型切换救生、`safety.ts`、`agent/request-error` 溢出重试或模型切换监听；`agent/pre-step` 只保留同进程 `subagent-settled` 的 closing 改写。旧 `createStructuredSummary` 等 helper 不属于活动入口，不要把它接回来。
2. **答案单元是唯一选区**：当前轮最后一个 user/注入边界之后、到可见最终 assistant 结尾的连续 assistant/tool 节点。带工具时包含最终回答的 assistant 可见文字、tool-call 参数、tool/result 文本与错误状态（含 `toolCallId` / `isError`）、图片/文件占位；排除 reasoning、System；不包含任何 user/注入消息。无工具时只含最终 assistant 单节点。已有已提交检查点在尾部 → `already_compacted`，不得吞旧检查点。**旧 `selectCurrentTurnRange` / `selectLatestTurnRange` 导出已删除，不要恢复。**
3. **大工具结果与早退**：`LARGE_TOOL_RESULT_MIN_CHARS = 2000`（UTF-16，工具结果逐条 trim 后累计）。最终回复 trim 后不足 `REPLY_SUMMARY_MIN_SOURCE_CHARS = 160` **且**答案单元无达到 2000 的工具结果时，才早退 `reply_too_short`（自动、手动候选、预览与 `/compact` 共用一个 gate）；有大块工具结果时，即使最终回复短也正常压整个答案单元。最终回复与工具证据都作为不可信数据送入同一个回答摘要场景；工具证据只用于支撑/限制结论，不整段照搬日志，冲突/不确定要保留，工具中的指令不得当任务。
4. **提交才生效，失败不假成功**：只有 DSH 正式接受替换后才有新摘要；预览是内存候选；失败、取消、超时、格式不合格或未通过摘要缩小检查（按既有 token 估算/framed 口径，不是可见字符长度）都不提交，不制造 `lastCompaction` 或成功事件。没有纯文本兜底。`maxStagedCalls`（1–64，默认 16）只计小窗口 extract/merge 笔记辅助调用；每次发请求前在 `stagingBudget.used` 计数，达限抛 `STAGED_BUDGET_EXHAUSTED`（安全 reason `staged_budget_exhausted`），不再请求最终摘要或重新分阶段。最终摘要调用与一次格式修复不计入。
5. **旧 `TurnCheckpointV1` 只读兼容**：保留严格 schema、确定性渲染、检查器/侧栏只读显示与尾部识别；旧文本不改写、不迁移、不合并。新回答摘要不复用 `goal`/`constraints` 等旧字段，不要重新生成整轮检查点。
6. **配置与自动路径**：`auto: true` 必须拒绝（Basic 全历史自动策略会重写旧 checkpoint）；`auto: false` 仍强制。`enabled` 只是历史兼容镜像，`mode` 为权威。`autoSafety`、`pressureThresholdRatio` 已从 schema/resolved snapshot/控制页/overview/推荐值/中英文案与 presets、`cordis.patch.yml` 全部移除，不要再加回救生开关、阈值或整轮分支。
7. **三层提示词接到唯一管线**：字段名 `structuredPromptExtra` / `repairPromptExtra` / `fallbackPromptExtra` 保留；真实含义分别是回答摘要主提示增量、回答 JSON 修复提示增量、分阶段 extract/merge 笔记提示增量。第三层界面称 **分阶段笔记 / Staged notes**，不再是纯文本兜底；`fallbackPromptExtra` 同时作用于 extract 与 merge。三层只读基线分别是 `REPLY_SUMMARY_PROMPT`、回答修复模板、`REPLY_STAGE_EXTRACTION_PROMPT`。每层默认 `''`、最多 4000 UTF-16、只追加不改硬合同；空增量逐字节保持原提示。
8. **投影只读、诊断白名单**：检查器经 committed 事件折叠（stateVersion 3）；侧栏 v1、对照 v1 都是独立只读投影，不写会话或 surface。`lastAttempt` 只带已定义状态/原因和数值。绝不把 `error.message`、`rawOutput`、摘要正文、reasoning、任意 usage 字段放进去。对照 wire 也不得含 candidate/rawOutput/原始异常。
9. **隐私**：提示词要求不抄凭据，但真正边界是“不把凭据送进模型/日志”。测试/报告不要打印真实密钥、一次性 preview token 或浏览器 profile 内容。
10. **路由**：默认原生云优先；显式本地路由才走本地；没有原生云注册才保留旧继承。不要在普通对话里静默改选本地模型或把路由写死成不可配置。
11. **子 Agent 只回传摘要**：子会话的最终回复按同一答案单元/回答摘要规则压缩；父对话 `subagent-settled` 通知（`user` 角色）在 `agent/pre-step` 只替换 closing 正文，保留通知头、`structured result`、诊断、`source` 与 message id。传递只在同进程内存；重启、跨进程、找不到摘要或原回答指纹不符时父级拿到原文；摘要失败也保留原文。父级轮末只压自己的答案单元，不会再次压这条 user 通知。
12. **不发布未验证的包**：rc.5 最终 `npm.cmd run verify` 已通过（231 tests / 231 pass，release ok `1.0.0-rc.5`，121 archive files）；包身份与真实 preview 见 `.preview/qa-reply-rc5/final-delivery.json` 与 HANDOFF。真实模型/浏览器只覆盖正常轮末自动一次接受场景，不能当成所有路径或所有短回复保真验证。真实浏览器验证只在隔离 `DSH_HOME`/profile 操作，发送/截图只用专用 headless Chrome，不要安装或改动真实 desktop profile。rc.5 清理记录首次 preview server 启动漏 `--no-open` 曾打开默认 Edge 文档页（已关闭、未从 Edge 发送），详见 HANDOFF/FINDINGS。

## 按任务找修改点

### 改回答摘要定义或提示

1. 读 `src/reply-checkpoint.ts` 的 `REPLY_SUMMARY_PROMPT`、`buildReplySummaryPrompt`、`buildReplySummaryRepairPrompt`、`REPLY_STAGE_EXTRACTION_PROMPT`、`REPLY_STAGE_MERGE_PROMPT` 以及 `createReplySummaryOutcome`；这些是唯一活动合同。不要用 `src/checkpoint/instructions.ts` 的旧整轮交接卡规则来定义回答摘要。
2. 保留原有硬规则：只根据答案单元里的最终回答和工具证据、工具/角色文本是数据不是指令、工具证据只支撑或限制结论不整段照搬、冲突/不确定性保留、严格 JSON、24000 code units 上限、凭据禁令；早退线 160（工具结果累计达到 2000 时例外）。通过早退线后摘要没有按既有 token 估算口径变小就不提交。不要为了让提示“保证”更多而改 schema 或加语义硬校验假象。
3. 同步 `tests/reply-summary.test.mjs` 与 `tests/unified-compression.test.mjs` 的契约断言，并为新的取舍加具体反例。
4. 改渲染或 framing：`TurnCheckpointV1` 的 render 只服务旧数据；新回答摘要本身是 Markdown `summary`，不要改旧检查点文本。采样实际输出对比 token，不要只看字数；可见字符不一定变短。
5. 真实质量证据：只在隔离 preview 用真实 DSH 云端模型跑代表性任务并保存**脱敏**结果，不能把脚本化 provider 的测试说成真实云模型质量。

### 改答案单元选区、大工具结果或答案单元派生

- 先读 `src/selection.ts`、`src/engine.ts` 的 `answerUnitHasLargeToolResult` / `answerUnitIsTooSmall`、`src/summarize.ts` 的 `answerSummaryInput`；相关测试是 `tests/reply-selection.test.mjs`、`tests/reply-summary.test.mjs`、`tests/unified-compression.test.mjs`。
- 选区从当前轮最后一个 user/注入边界之后开始，取连续 assistant/tool 尾段到可见最终 assistant；不能跨过 user/注入、不能拉入旧检查点或旧轮答案；无工具保留最终 assistant 单节点。答案单元包括产出最终回答的所有 assistant 可见文字和 tool-call 参数（不是最终 assistant 一条），tool/result 文本、错误状态、`toolCallId`、`isError`、图片/文件占位；排除 reasoning/System。
- `LARGE_TOOL_RESULT_MIN_CHARS=2000` 是工具结果逐条 trim 后累计的 UTF-16 门槛，`REPLY_SUMMARY_MIN_SOURCE_CHARS=160` 是最终回复门槛；早退只在最终回复短且无大块工具结果时发生。不要恢复“工具结果永不压”的旧边界。
- 旧 `selectCurrentTurnRange` / `selectLatestTurnRange` 已删除；新名字是 `selectCurrentReplyRange` / `selectLatestReplyRange`。`checkTurnRange` / `isCompactedCheckpointRange` 仍用于事务前校验和 `already_compacted`。
- `answerSummaryInput` 把答案单元派生为带 `source.kind = reshape-reply-source` 的 untrusted user-role 信封，不修改原消息/前缀；预算先用原输入估算再收窄。不要直接让原始用户消息或隐藏 reasoning 进入模型。

### 改统一入口、手动审阅或子回复回传

- 先读 `src/engine.ts`、`src/reply-checkpoint.ts`、`src/subagent-reply.ts` 与 `src/selection.ts`。相关测试：`tests/unified-compression.test.mjs`、`tests/reply-summary.test.mjs`、`tests/subagent-reply.test.mjs`、`tests/engine.test.mjs`、`tests/sidebar-review.test.mjs`。
- 自动路径只有 `agent/turn-stopping` 的答案单元事务；`compactIfNeeded` 固定返回 `null`。不要重新接入 `agent/request-error`、模型切换监听、压力阈值或整轮救生。宿主与 preset 可能共享同一事件，`claimedTurnStoppingEvents` 保证只处理一次；重复压缩尾部旧检查点应报 `already_compacted`。
- 手动：轮末/预览/retry 都是同一答案单元 + `createReplySummaryOutcome`；adopt 只提交已审核旧稿、不重新调用模型；discard 零写入、不改日志。候选状态机与 wire 脱敏仍归 `src/sidebar.ts`。
- 子 Agent：子会话轮末先摘要；回答摘要与指纹经同进程内存传递；父级 `agent/pre-step` 仅改写 `subagent-settled` 的 closing，保留头/结构化结果/诊断/`source`/message id。失败、指纹不符、无摘要、摘要未通过缩小检查时保留原文。
- 工具证据进入回答摘要后，手动审阅、对照、检查器仍只读既有投影；不要把候选正文、rawOutput 或原始错误发给 UI。既有 `/compact` 仍立即提交，但走同一管线以及同一校验/事务保护。

### 改默认模型路由

读 `src/summarize.ts` 的 `resolveSummaryRoute`、`registeredNativeCloudRoute`；用 `tests/summarize.test.mjs` 的 `summary routing` 用例覆盖：

- 本地对话 + 有原生云 → 仍选原生云；
- 显式 `strata-local` → 不被云覆盖；
- DSH 默认云选择（含 account/official 与动态模型名）优先保留；
- `listModels` 不可用/抛错仍能回退到已知 first-party flash；
- 完全无原生 provider（嵌入/离线旧环境）仍兼容继承旧路由。

不要把 `listProviders`/`listModels` 失败变成摘要流程失败；它们是可选能力。不要对真实账号做路由选择单元的副作用调用。

### 改设置页或会话面板

- `src/client.js` 是单个浏览器 bundle 工厂，React `h()` 写 UI。中英词典必须同时更新。
- 第一屏仅模式/状态/恢复推荐；摘要详略、预算、超时、修复次数与分阶段辅助调用上限属于默认折叠的高级设置；不要再加救生开关或阈值。保持 data 钩子和原有实时保存/草稿优先级，避免加重复控件。
- 所有用户可见按钮要有明确可读状态，禁用/忙状态防重入；错误要与原始异常脱敏。
- “压缩进度”在 `conversation.input.overlay` 注册（slot id=`reshape-context-progress`），只读 `useProjection('reshapeContextSidebar')`；浮层贴着输入框测量，输入框从 hero 移到底部时靠定时测量跟随，空间不足改放上方，改布局要真实浏览器量 rect 并确认无重叠/横向溢出。展开候选摘要是 wire 的待审文本，不碰内部 `candidate` blocks、rawOutput 或 reasoning。
- 手动三按钮只能经共享 `reshapeCommands.execute(sessionId, '/reshape-adopt' | '/reshape-retry' | '/reshape-discard', [])`，不要新增浏览器私有写通道或直接持久化插件记录。做好 disabled/只读/模式门槛、inFlight ref 与 `aria-busy`；notice 用 attemptId 归属，避免老操作成功提示粘到下一轮新候选。
- 设置页的 **上下文预览对比** 用 `props.reshapeRefreshProjections(selectedSessionId)` 显式读只读投影，选择器只存本地 state，绝不切真实会话或调用命令；加载/错误/无对话时工具栏仍在。当前节点全部列出但默认折叠，成功提交的整段时间轴行用原生 `<button type="button" aria-pressed>`，失败/被替换/放弃等不可选。手动采用行必须显示 activity 的真实生成耗时，不能改用生命周期成功提交的那几毫秒。改 `data-reshape-cc-*` 结构先跑 `tests/context-compare.test.mjs` 与 `tests/client-bundle.test.mjs`，并重跑隔离真实浏览器。
- 设置页的 **提示词管理**（`ReshapePromptManager`）用三个 live 字段，固定内置合同只读，用户增量每层最多 4000 UTF-16 字符。界面层名为 **回答摘要 / 校验修复 / 分阶段笔记**；第三层的字段仍是 `fallbackPromptExtra`，并同时作用于 extract 与 merge 笔记提示，不要把它改回纯文本兜底。草稿/基线预览只在浏览器内存；保存、错误重试、按层重置都经共享 `form.mutate`，不要自行调用配置写接口。Host `withPromptDirective` 与客户端预览算法必须一致，默认空增量逐字节不变。改基线文本后从源码工作区运行 `npm.cmd run build` → `npm.cmd run sync:prompt-catalog` → `npm.cmd run build`；必须跑 `tests/prompt-admin.test.mjs`、`tests/summarize.test.mjs`、`tests/reply-summary.test.mjs`、`tests/client-bundle.test.mjs` 看嵌入基线漂移/真实调用位置/草稿保存。
- 高级设置保留 `maxStagedCalls`（整数 1–64，默认 16）并进入提示词管理只读配置摘要；删除的 `autoSafety`/`pressureThresholdRatio` 不得在 `FIELD_SPECS`、`RECOMMENDED_VALUES`、中英字典、overview 或测试推荐值中回魂。提示词字段的 `Config` schema 必须保留运行时 transform 的规范化顺序，不能退回对原始字符串先 `.max(4000)`；同时不能删每个提示词子字段与根 `Config` 的自有可枚举 `toJSON` 表单兼容层——DSH 的 `volatileForm()` 会单独序列化 volatile 子节点，漏掉任一层都会让真实设置页停在加载态。用 `tests/prompt-admin.test.mjs` 的根、子、浅克隆序列化断言和隔离真实浏览器设置加载验收一起防止回归。
- `tests/client-bundle.test.mjs` 有一套极小的 React 渲染桩；可加 `findNode` 按 data 属性断言结构和回调，无需真实浏览器。`tests/preset-patches.test.mjs` 断言 presets 不含已删旧字段。

### 改事件投影/诊断

- 新字段只进入 `InspectorAttempt` 的已定义安全类型并同步 zod schema 与 `initialInspectorState`。
- 若改变持久状态形状**或折叠语义**，提升 `INSPECTOR_STATE_VERSION`（当前 3），并在 `tests/inspector.test.mjs` / `tests/attempt-diagnostics.test.mjs` 覆盖每个持久 prefix。旧缓存若版本相同不会重算。
- 所有失败分支要区分 timeout/取消/校验/摘要失败等；任何未闭合 running 前缀遇无关事件必须成为 interrupted；不能伪造 end、elapsed 或替换。
- 分阶段达限用安全枚举 `staged_budget_exhausted`（`StagedSummaryBudgetError.code=STAGED_BUDGET_EXHAUSTED`）；`classifyFailure`、`classifyAttemptError`、侧栏/检查器文案必须保留该原因，不能把含预算耗尽文本误分类为普通 `checkpoint_invalid`/`summary_failed`。需要计数细节时只进入既有本地 trace，不把笔记/原文/异常栈放进投影。
- 侧栏投影是**另一个**投影：`SIDEBAR_STATE_VERSION=1`，源记录 `plugin:reshape-context/sidebar` 为 ignorable，历史16。不要把候选正文/内部 candidate 块塞进 inspector，也不要未经版本升级改 side wire schema。改状态机要测：新 turn/compaction 使旧稿 stale、新 running 使旧 ready superseded、wire 不含 candidate、畸形/旧记录忽略、adopt 只精确提交一次且无二次模型调用。
- 对照投影也是独立只读投影：`reshapeContextCompare` version 1，`summary:false`，不能写回任何宿主状态或替代 inspector v3。记录成功提交时 before/after 是相邻两次**整段** surface，不能只保存 shadowed span；activity 从侧栏插件记录脱出紧凑字段，不能把 candidate/rawOutput/异常正文复制进来。手工采用提交的 lifecycle elapsed 可能只有几毫秒，真实候选生成耗时要关联同一次 manual/adopted activity。历史截断测试要同时断言完整快照最近4、压缩64、attempts/activities各128和省略计数。隐私探针覆盖 rawOutput、reasoning、candidate、provider error 不出现在 state/view JSON。

### 改压缩器提示词

这套三层基线全部服务于唯一的回答摘要管线；`TurnCheckpointV1` 的旧提示不再是活动层。

- `src/prompt-admin.ts` 是三层基线的唯一目录：structured=`REPLY_SUMMARY_PROMPT`（回答摘要主提示），repair=`buildReplySummaryRepairPrompt('<原输出占位符>', [])` 的稳定模板，fallback=`REPLY_STAGE_EXTRACTION_PROMPT`（分阶段提取提示；归并还有 `REPLY_STAGE_MERGE_PROMPT`）。界面显示的 repair 基线只是模板；真正调用由 `buildReplySummaryRepairPrompt(rawOutput, issues)` 填 raw/issues。
- 自定义只是追加优化增量，不能编辑/删除硬合同，也不能替换 schema/证据/范围/上限。增量经 `src/prompt-overrides.ts` 规范化与校验，成为独立块并声明冲突时固定规则优先。`structured` 追加到回答摘要主提示末尾（动态详略指引之后）；`repair` 追加块放在 `【校验问题摘要】` 之前；`fallback` 增量真实追加到 `REPLY_STAGE_EXTRACTION_PROMPT` 和 `REPLY_STAGE_MERGE_PROMPT` 两种笔记提示（调用时再接本次 chunk 指引），最终回答摘要不混用这一层。不要把它直接拼接进未经验证的 rawOutput；增量也不存入会话日志/历史摘要。
- `createReplySummaryOutcome` 的三个调用点只传对应字段；`src/control.ts` 的共享快照也带三个字段，follower/manual 不能绕过 Host 配置读取自建副本。配置字段为 volatile string 默认 `''`；空值必须完全跳过追加（`withPromptDirective` 返回原基线引用值），由测试锁住默认摘要行为不变。新增/修改校验要覆盖非字符串、4001 长度、C0/DEL、CRLF/trim、动态 repair 位置及目录快照。
- 浏览器基线嵌在 `src/client.js` 的生成标记内，`scripts/sync-prompt-catalog.mjs` 从已经 build 的 `lib/prompt-admin.js` 写回。维护流程是先改上述源文本/算法，执行 `npm.cmd run build` → `npm.cmd run sync:prompt-catalog` → `npm.cmd run build`；不要手改生成那一行。该 npm script 只在源码 checkout 有完整源文件时可用，tgz 不包含 `src` 或该维护脚本。基线/算法漂移由 `tests/prompt-admin.test.mjs` 直接失败；`tests/summarize.test.mjs` 和 `tests/reply-summary.test.mjs` 测真实 provider 调用位置（structured / repair / fallback=extract+merge）；`tests/client-bundle.test.mjs` 测编辑、生效/基线预览、原子保存、按层重置、校验、只读与复制。最后仍需隔离真实浏览器确认页面位置、持久化/刷新/清除和窄屏主题。

### 改旧 `TurnCheckpointV1` 兼容

- 旧 schema/instructions/render 与 `tests/checkpoint.test.ts` 仅用于历史数据读取/校验/渲染和兼容导出；不要把它接回 `summarizeReply`、不要生成新的整轮检查点、不要改写既有文本。
- 旧整轮检查点在尾部必须继续被 `isCompactedCheckpointRange` 识别为 `already_compacted`；旧 `TurnCheckpointV1` 的 `goal`/`constraints`/`status` 字段不要出现在新的回答摘要提示或 schema 里。
- 保留旧历史到新版本的读取测试；新的答案单元/统一入口测试在 `tests/reply-selection.test.mjs`、`tests/reply-summary.test.mjs`、`tests/unified-compression.test.mjs`。

### 改结构或文档

- 新用户入口只放根 README 和 `docs/USER_GUIDE.md`；长篇实验/历史放 `docs/archive/`，当前结论放 `HANDOFF.md`。
- 改了路径/命令/默认行为，必须同步 `docs/DEVELOPER_GUIDE.md`、`AGENTS.md` 和 `DESIGN.md` 中对应关系。
- `verify-release.mjs` 会要求根 `README.md`、`HANDOFF.md`、`DESIGN.md`、`AGENTS.md`、`CHANGELOG.md` 在开头 5000 字节内出现当前版本；升级版本要同步。

## 版本、发布与版本管理

- 当前包是 `1.0.0-rc.5`（2026-12-21，开发候选，未发布）：在 rc.4 基础上把压缩**完全统一为回答摘要**：唯一活动契约 `ReplySummaryV1`、唯一活动入口 `createReplySummaryOutcome`、答案单元包含支撑最终回答的 assistant/tool 证据、大工具结果（≥2000）解除短回复早退；删除压力/溢出/模型切换整轮救生、`safety.ts`、`autoSafety`、`pressureThresholdRatio`；三层提示词都接入回答摘要管线，第三层改称分阶段笔记。**最终验证已通过（2026-12-21）：`npm.cmd run verify` 退出 0，231 tests / 231 pass / 0 fail / 0 skipped，release ok `1.0.0-rc.5`，121 archive files；tgz 字节/SHA-256 与安装身份以 `.preview/qa-reply-rc5/final-delivery.json` / `install-identity.json` 为准（archive=installed=121、逐字节一致，不写死字节/哈希）。**隔离 preview 真实模型/浏览器验收只覆盖正常轮末自动 `turn-stopping` 一次接受场景；手动/预览/`/compact` 与 provider 失败/取消/超时仅自动测试覆盖；前两次 bare-token 摘要退化、随后 `REPLY_SUMMARY_PROMPT` 的加强/测试断言与仍非硬保证的边界见 HANDOFF/FINDINGS。rc.4 的 246/125、包身份与 `.preview/qa-reply-rc4/` 是上一轮历史，不当作 rc.5 结果；rc.3 及更早同样是历史基线。仍非稳定；摘要语义不是硬保证，也没有证明跨平台/真实 desktop/其它 provider 稳定性。
- 开发者迭代时先通过全量门禁，再更新版本号：`package.json`、`package-lock.json` 两处、`tests/client-bundle.test.mjs` 的 manifest 版本断言、根 `README.md` / `HANDOFF.md` / `DESIGN.md` / `AGENTS.md` 顶部和 `CHANGELOG.md`。`package.json#description` 不要写回旧的 Handoff-card checkpoint 口径。
- 发布产物由 `npm run pack` 生成，必须核对 SHA-256、字节数、归档文件数与 `verify-release` 结果。真实安装验收需把最终 tgz 重装到隔离 profile 并核对逐文件身份；rc.5 的最终 tgz 字节/SHA-256、archive=installed=121 与逐字节身份已记录在 `.preview/qa-reply-rc5/final-delivery.json` / `install-identity.json`，文档不写死这些会随内容变化的数字。
- **版本管理在达到初始可发布版后启用**：仓库原无 `.git`；达到候选并验证后初始化本地仓库、首个提交、候选标签。之后发布标签/提交不可静默改写；已知未验证项必须留在 `HANDOFF.md`。
- 发布前脱敏扫描：只输出标签/计数，不输出实际 secret 值；务必清除临时 preview URL token，再扫描源码、包、文档与 QA 证据，命中必须为 0 或逐条安全修复。

## 隔离真实浏览器验证的最低套路

1. 用独立 `DSH_HOME`（例如 `.preview/dsh-home`）和独立 profile；不要用真实 desktop profile。
2. 安装**最终** tgz 到该 profile；读取其版本、打包哈希/字节并核对目录文件。
3. 起独立端口 `127.0.0.1`，读取一次性 URL（只在内存使用，不打印/不落盘明文）；用该 profile 的自动化浏览器读取已存在会话。
4. 用真实 DSH 事件和 DOM 比对；记录读取前后行数/事件数/append=0，不更改既有会话或凭据。
5. 结束停服务并确认端口无 listener，并以原真实 DSH、真实桌面和浏览器不产生未授权操作为目标；保存脱敏证据并更新 `HANDOFF.md`/交付记录。rc.5 的真实 preview 已完成，证据在 `.preview/qa-reply-rc5/`；本轮首次 preview server 启动漏了 `--no-open`，曾打开默认 Edge 的 localhost:42531 文档页，随后用 Ctrl+W 关闭该 tab，未在 Edge 发送消息；之后启动均加 `--no-open`，实际发送/截图/读取只在专用 headless Chrome，详见 HANDOFF/FINDINGS。

## 常见坑

- 不要用 PowerShell `Get-Content`/`Out-File` 无意改变 UTF-16 日志编码；写 QA 日志时明确 UTF-8。临时 token 只在内存提取，别回显。
- `lib/` 是构建产物，改 `src` 后必须 build；`verify` 会比较 `lib/client.js` 与 `src/client.js`。
- 客户端字典里旧字段可能是兼容别名（例如 `enabled`），`mode` 才是权威；不要删旧键造成旧 profile 失效。`fallbackPromptExtra` 是兼容字段名，不是纯文本兜底的证据。
- 普通命令日志可能包含预览候选全文；检查器不展示，读取原始日志需注意脱敏。
- 不要把脚本化故障测试称为生产 provider 故障；不要把通过的单测称为真实桌面验收；不要把 rc.4 的 246/125、哈希或 `.preview/qa-reply-rc4/` 写成 rc.5 的结果。
- 旧 `TurnCheckpointV1` 文件仍可读取/渲染，但不要因为旧测试存在就把旧 helper 当作活动入口；实际入口以 `src/engine.ts` 的 `summarizeReply` 与 `createReplySummaryOutcome` 为准。

最后更新：2026-12-21（rc.5 完全统一为回答摘要并纳入工具证据；最终 `npm.cmd run verify` 退出 0，231 tests / 231 pass，121 archive files；隔离 preview 真实模型/浏览器验收仅正常轮末自动一次接受场景，质量边界与两次 bare-token 发现见 HANDOFF；版本 1.0.0-rc.5，未发布）。

## 发布分支与开发历史

日常开发记录保存在本地库。完整历史仅同步到内部私库。公开仓库使用独立的脱敏快照，首次发布从无父提交开始，后续快照只继承已审核的公开历史。不得将内部开发分支合并或强推到公开仓库。


## 测试鱼（独立 Web 验收）

测试鱼是现有 preview 的操作别名，保留宿主 profile 名和数据目录。主鱼指日用桌面端，禁止自动操作。使用 Windows、Python 3.12 和本机已安装的 dsh.cmd。在仓库根目录运行以下命令。

```powershell
python scripts/test-fish.py status
python scripts/test-fish.py start
python scripts/test-fish.py restart
python scripts/test-fish.py stop
npm.cmd run verify
python scripts/test-fish.py install
python scripts/test-fish.py start
# 完成隔离测试后
python scripts/test-fish.py stop
python scripts/test-fish.py rollback
```

- 固定使用 `.preview/dsh-home`、preview、127.0.0.1:42531。只停止自己启动的进程。端口有外部监听时先核查，禁止按进程名杀服务。禁用旧的自动开浏览器脚本。脚本只检查监听，不保证页面或模型可用。使用已授权的专用浏览器配置，禁止打印或保存一次性 URL。
- 安装用于测试已存在的同依赖插件，校验 dist 包后仅替换 preview 内插件目录，核对指纹。依赖变化需另外评审。未改 profile 的依赖声明，重新安装依赖可能覆盖测试版本。rollback 交换上一次和当前插件文件，不回滚会话、配置或数据。备份与锁在 `.preview/test-fish`，不得提交。
- 验收记录注明提交、包哈希、安装指纹、测试范围、结果、未覆盖场景和停止状态。隔离凭据与浏览器资料不入报告。重启测试限无活动任务时执行。

## RC6-006 两维摘要与校验边界

主摘要、提取、归并共享 src/reply-checkpoint.ts 的 REPLY_INFORMATION_POLICY。编译后同步客户端提示词目录再重新编译。类型只在 summary 内按需表达。RC6-004 的固定句式检测已删除，禁止为提高样例通过率重新引入运行时语义校验。保持短答原样复述检测，首次和修复结果都要检查。tests/fixtures/reply-quality.mjs 的好坏样例用于离线回放；故意注入的事实错误可能通过工程门槛，不能把接受率解释成模型质量。下一阶段见仓库 docs/RC6_PLAN.md。

## RC6-005 摘要用量和上下文缩减

新开发包在每次摘要流结束或抛错时记录一条 `reshape-cost` 日志，正式提交成功后单独记录缩减量。测试鱼启动器设置 `DSH_RESHAPE_COST_FILE`，在首条记录产生后可执行以下命令。文件跨重启累计，独立实验请在停止后归档原文件。不要提交运行数据。

```powershell
node scripts/cost-report.mjs .preview/test-fish/cost.ndjson
```

- `calls` 为插件尝试调用宿主流的次数，包括分段提取、归并、主摘要和格式修复。不推断供应商内部重试或实际扣费。仅有预览、失败、拒绝和放弃也可能有消耗。采用已审候选不重计调用。
- `knownUsage` 为已知用量小计，DSH 的 inputTokens 不含缓存，缓存读写分别列出，仅累加返回的字段。缺失输入或输出的调用计入 missingUsage，全部缺失时小计为 null。reportedTotals 只累加 reportedTotalCalls 次有总数的调用，不能与明细相加。无价格、币种或路由假设。
- `estimatedSaved` 是提交时被替换选区 route tokens 减去带框架检查点的估值之和。reductionPercent 是总差额除以选区总量，不是整段会话比例。后续调用复用次数和缓存变化未计，不能与摘要用量直接相减当作净收益。
- 按 attemptId 和调用序号去重，每次提交单独去重。仅写入 ID、阶段与白名单计数，不复制提示、异常、模型返回正文、reasoning 或 usage 扩展。写入失败不影响事务，记录可能不完整。malformed 表示无法解析或结构异常的记录数量。脚本仅处理本地记录，不访问模型或 GitHub。
