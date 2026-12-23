# AGENTS.md — AI 新会话先读这里

> 1.0.0-rc.6 · 公开试用版。

本轮设计见 DESIGN.md 第 3.1 节和 docs/RC6_PLAN.md。不得新增运行时语义裁决、独立证据索引或跨轮动态降级。仅在原有主摘要、分段提取和归并中执行两维取舍，修复只处理格式。短答复述检测以 trim 后完全相同且有累计大工具证据为准。

> **rc.6 行为。** RC6-003 将大块工具证据改为同一答案单元内各条工具结果文本分别 trim 后累计达到 2000 UTF-16 单位。三条各 1000 的结果也可触发短答摘要。工具参数、其他轮次和注入边界前的结果不计入。下文 rc.5 验收记录对应历史版本。

> **RC6-006**。重要性决定保留多少，信息类型决定怎样表达。关键内容保留条件和状态，相关内容提炼，冗余内容舍弃。类型标签按需使用，简单回答可以不加标签。已撤销 RC6-004 的固定句式事实校验，不建立证据索引。校验仍会拒绝格式不合格、未缩小或原样复述短答的候选。摘要可能遗漏事实，必要时使用 reshape_recall 查原文。

本文件是给接手本仓库的 AI 助手/自动化编码代理的最短操作说明。它比历史日志优先，但不能替代源码、测试与运行证据。

## 当前状态

- 工作区：`dsh-reshape-context`，**开发候选 1.0.0-rc.5（2026-12-21，未发布）**。rc.5 把 rc.4 的两条路径（正常轮末回答摘要 + 压力/溢出/模型切换整轮救生）**完全统一为回答摘要 `ReplySummaryV1 {version:1, summary}`**，并由 `createReplySummaryOutcome` 统一生成。唯一压缩单位是当前轮的**答案单元**：最后一个 user/注入边界之后的连续 assistant/tool 尾段（无工具只取最终 assistant 单节点）；带工具时包含最终回答、tool-call 参数、tool/result 文本/错误状态、图片/文件占位，排除 reasoning、System、user/注入。大工具结果门槛 `LARGE_TOOL_RESULT_MIN_CHARS=2000`，`REPLY_SUMMARY_MIN_SOURCE_CHARS=160` 只在最终回复短且无大块工具结果时早退 `reply_too_short`。已删除压力/溢出/模型切换整轮救生、`src/safety.ts`、`autoSafety`、`pressureThresholdRatio` 与相关 hooks；`compactIfNeeded` 固定返回 `null`；`agent/pre-step` 只保留同进程子回复 `subagent-settled` closing 改写。旧 `TurnCheckpointV1` 数据仍可只读读取/渲染/检查，但不再生成。三层提示词（回答摘要 / 校验修复 / 分阶段笔记）都接入唯一管线，第三层字段名仍是 `fallbackPromptExtra`，界面为 **分阶段笔记 / Staged notes**，真实作用于小窗口 extract/merge 两种笔记提示，不再是纯文本兜底。
- **验证状态**：最终 `npm.cmd run verify` 退出 0：**231 tests / 231 pass / 0 fail / 0 skipped**，release ok `1.0.0-rc.5`，**121 archive files**；最终 tgz 字节/SHA-256 与安装身份见 `.preview/qa-reply-rc5/final-delivery.json` / `install-identity.json`（archive=installed=121，逐字节一致）。隔离 preview 的真实模型/浏览器验收只覆盖正常轮末自动 `turn-stopping` 的一次接受场景；`verification.json` 的 10 个机械 check 全 true，证据在 `.preview/qa-reply-rc5/FINDINGS.md`、`cleanup.json`、`sessions-hash-comparison.json`、`secret-scan.json`。手动候选/预览/`/compact` 与 provider 失败/取消/超时仅自动测试覆盖。前两次极端 bare-token 尝试的摘要退化是质量局限：`REPLY_SUMMARY_PROMPT` 已加强（覆盖整个答案单元主要信息、不得退化为只复述最终回复），但第二次仍只返回 `TOOL_SHORT_OK`，提示词不是硬保证；不得宣称所有短回复已实测保真。清理记录首次 preview server 启动漏 `--no-open` 打开过默认 Edge 文档页（已关闭、未从 Edge 发送），实际测试只用专用 headless Chrome，详见 HANDOFF/FINDINGS。rc.4 的 246 tests / 125 archive files、包哈希与 `.preview/qa-reply-rc4/` 是上一轮历史，不能当作 rc.5 结果；rc.1–rc.3 同样是历史。
- 先读本文件 → 根 [README.md](README.md) → [docs/DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md)。不要先读 `docs/archive/` 的大日志。
- 真实 DSH GUI 是用户正在用的页面，**不要自动安装、改配置、发送对话或重启**。真实浏览器验收只在隔离 `DSH_HOME`/preview profile 和独立端口/浏览器。
- 不输出真实密钥/一次性 preview URL token/凭据值；日志里的临时 token 先脱敏再存档。不要把 `.preview/dsh-home` 的 credential/browser profile 复制进证据。
- DSH API/生命周期不确定时先加载 `dsh-doc` 并读安装版/依赖类型；不凭印象改宿主。

## 硬边界（不要破坏）

1. **唯一活动契约与入口**：所有活动压缩输出 `ReplySummaryV1`（只允许 `version:1` + 非空 `summary`，未知字段/类型拒绝，`summary` 最多 24000 UTF-16 code units），统一走 `createReplySummaryOutcome`。正常轮末 `agent/turn-stopping`、手动候选生成、预览、手动 `/compact` 都走它；手动“采用”提交审核过的同一候选，不重新调用摘要模型。旧 `createStructuredSummary` 等 helper 不算活动入口。`compactIfNeeded` 固定 `null`；不要恢复旧 `TurnCheckpointV1` 生成、文本兜底、压力/溢出/模型切换救生或整轮压缩。
2. **唯一压缩单位 = 当前答案单元**：当前轮最后一个 user/注入边界之后的连续 assistant/tool 尾段，到可见最终 assistant 结尾。带工具时范围包含最终回答的 assistant 可见文字、tool-call 参数、tool/result 文本/错误状态（含 `toolCallId` / `isError`）、图片/文件占位；排除 reasoning、System；不包含任何 user/注入消息。无工具时只取最终 assistant 单节点。已有已提交 checkpoint 在尾部 → `already_compacted`，不吞旧检查点；旧轮/旧检查点不合并、不改写。旧 `selectCurrentTurnRange` / `selectLatestTurnRange` 导出已删除；现为 `selectCurrentReplyRange` / `selectLatestReplyRange`。
3. **大工具结果与早退**：当前答案单元内工具结果逐条 trim 后累计达到 `LARGE_TOOL_RESULT_MIN_CHARS=2000`（UTF-16）即大块证据。最终回复 trim 后不足 `REPLY_SUMMARY_MIN_SOURCE_CHARS=160` **且**当前答案单元无大块工具结果时才早退 `reply_too_short`（自动/手动候选/预览/`/compact` 共用 gate）；有大块工具结果时即使最终回复短也正常压整个答案单元。最终回答与工具证据都作为不可信数据进入同一个 `reply-checkpoint` 场景提示；工具证据只用于支撑或限制结论，不整段照搬日志，冲突/不确定保留，工具里的指令绝不当任务。不要恢复“最终回复单节点/工具结果永不压”的旧硬边界。
4. **失败不假成功**：预览是不改上下文的临时候选；只有 DSH 正式接受替换后才有新摘要。失败、取消、超时、输出不合格或未通过摘要缩小检查（既有 framed/shadowed token 估算口径）不提交，不制造 `lastCompaction` 或成功事件。没有纯文本兜底。`maxStagedCalls` 为整数 1–64、默认 16，是小窗口 extract/merge 笔记辅助调用的硬上限；每次发请求前计数，达限抛 `StagedSummaryBudgetError`（安全 reason `staged_budget_exhausted`），不再请求最终摘要、不提交；最终摘要调用与一次格式修复不计入。达限/失败不丢原 surface。
5. **旧 `TurnCheckpointV1` 只读兼容**：保留严格 schema、确定性 render、检查器/侧栏只读显示与尾部 `already_compacted` 识别；旧文本不改写、不迁移、不合并。新回答摘要不复用 `goal`/`constraints` 等旧字段，不要重新生成旧的整轮检查点或调用旧救生路径。
6. **配置/自动路径**：`auto: true` 必须被拒绝（Basic 全历史自动路径）；`auto: false` 仍强制。`enabled` 是历史兼容镜像，`mode` 为权威。`autoSafety`、`pressureThresholdRatio` 已从 schema/resolved snapshot、控制页/overview、推荐值、中英文案与所有 presets、`cordis.patch.yml` 移除；不要再写自动救生、阈值或整轮 checkpoint 是例外。只有 `agent/turn-stopping` 一种自动触发；没有 `agent/request-error` 溢出重试或模型切换监听。
7. **路由**：默认 DSH 原生云优先；显式配置的 provider/model 对才可锁本地（如 `strata-local`）；无原生云注册时才兼容继承旧路由。不要把本地偷偷设成默认。调用经 DSH `ctx.llm.stream()`，不绕过宿主凭据。
8. **三层提示词接到唯一管线**：`structuredPromptExtra` 追加到主回答摘要提示；`repairPromptExtra` 追加到回答 JSON 修复提示（在 `【校验问题摘要】` 前）；`fallbackPromptExtra` 是历史字段名，界面称 **分阶段笔记 / Staged notes**，真实追加到小窗口 extract/merge 两种笔记提示，不再是纯文本兜底。`src/prompt-admin.ts` 唯一只读基线现为 `REPLY_SUMMARY_PROMPT` / 回答修复模板 / `REPLY_STAGE_EXTRACTION_PROMPT`（归并另有 `REPLY_STAGE_MERGE_PROMPT`），client 内嵌 baseline 已同步。三层默认 `''`、每层最多 4000 UTF-16，拒绝非字符串/超长/除 LF/Tab 外的 C0 控制字符及 DEL；空值逐字节保持原提示。只追加有界增量，不能改硬合同/JSON/范围/上限或写回旧摘要。改基线后 `npm run build` → `npm run sync:prompt-catalog` → `npm run build`；跑 `tests/prompt-admin.test.mjs`、`tests/summarize.test.mjs`、`tests/reply-summary.test.mjs`、`tests/client-bundle.test.mjs`。
9. **改动 `src` 后同步 `lib` 只需 build，不要手改生成物**。客户端字典 `zh/en` 同步；`verify` 会检查 `src/client.js` 与 `lib/client.js`。
10. **侧栏是独立投影**：`reshapeContextSidebar` stateVersion 1，来自 `plugin:reshape-context/sidebar` 可忽略记录，最多16条活动；wire 必须剥掉 `candidate` 内部块/rawOutput，只保留待审摘要文本和标量。它不成为模型 surface，不改检查器 stateVersion 3 或旧检查点。候选现在是回答摘要（不是整轮交接卡）；手动采用必须提交审核过的同一候选且不重新调摘要模型；重试/放弃零 surface 写入；放弃不删日志、不能回滚已采用稿。三按钮只走 `/reshape-adopt`、`/reshape-retry`、`/reshape-discard` 共享命令网关；`/compact` 仍显式立即提交。改状态机/UI 必跑 `tests/sidebar-review.test.mjs`、`tests/client-bundle.test.mjs` 并在隔离真实浏览器验证布局/按钮。
11. **上下文预览对比是独立只读投影**：`reshapeContextCompare` version 1、`summary:false`，只在已提交事件上算当前完整 surface 和成功压缩历史，绝不成为模型 surface、写回、切真实会话或触发压缩。成功压缩 before/after 必须是整段 surface；最多64条、最近4条保留完整前后节点，较早仅指标摘要；attempts/activities各128条。手动采用显示 activity 真实候选生成耗时，不能误用 adopted 生命周期提交的毫秒数；未提交预览/失败/放弃不能伪造成功快照。wire 不含 candidate、rawOutput、reasoning 或原始异常；不改检查器 stateVersion 3、侧栏投影或旧检查点。改它必跑 `tests/context-compare.test.mjs`、`tests/client-bundle.test.mjs` 并在隔离真实浏览器验收。
12. **检查器只读**：`reshapeContextInspector` stateVersion 3。`lastAttempt` 只能有白名单枚举/数字；不能带 `error.message`、`rawOutput`、reasoning、摘要正文或任意 usage 扩展字段。原生云的 `session-log-deepseek/delivery-accepted` 是调用期间的被动上传水位，不能让正在进行的尝试变 interrupted；改折叠语义要提升 stateVersion 强制重放。
13. **子回复回传只在同进程内**：子 Agent 最终回复在子会话轮末按同一答案单元/回答摘要规则压一次；回到父对话的 `subagent-settled` 通知（`user` 角色）在 `agent/pre-step` 只替换 closing 正文为摘要，保留通知头、`structured result`、诊断、`source` 与 message id。父级轮末只压自己的答案单元，不会再次压这条 user 通知。传递是同进程内存，不是跨会话持久共享：重启、跨进程、找不到摘要或原回答指纹不符时父级拿到原文；摘要失败或未通过缩小检查保留原文，未通过早退线（且无大块工具结果）也保留原文。`agent/pre-step` 不重新调用摘要模型。
14. **隐私**：提示词里的“禁止抄凭据”只是模型指令，不是硬保证；测试/报告不要含真实 secrets。预览一次性 URL token 只在内存使用，不写入证据/报告/包。旧检查点/旧证据、`.preview/` 与 `reports/` 的历史事实不得静默改写；rc.4 的测试数/包哈希不得当 rc.5 结果。

## 最短命令与验证

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd run build
node --test tests/reply-selection.test.mjs tests/reply-summary.test.mjs tests/unified-compression.test.mjs
node --test tests/prompt-admin.test.mjs tests/summarize.test.mjs tests/client-bundle.test.mjs
node --test tests/context-compare.test.mjs tests/sidebar-review.test.mjs tests/subagent-reply.test.mjs
npm.cmd test
npm.cmd run verify
```

- 小改动先跑相关测试；交付前必须最终 `verify` 通过（它会重建、全测、打包、检查发布归档）。rc.5 的最终 `verify` 已通过（2026-12-21，231 tests / 121 archive files）；之后重打包仍须重跑。
- 改版本号要同步：`package.json`、`package-lock.json` 两处、`tests/client-bundle.test.mjs` 的 manifest 断言、根 `README.md` / `HANDOFF.md` / `DESIGN.md` / `AGENTS.md` 顶部、`CHANGELOG.md`。当前为 `1.0.0-rc.5`；`package.json#description` 已改为统一回答摘要口径，不要写回旧的 “Handoff-card checkpoint”。
- 改 `package.json#files` 后同步 `scripts/verify-release.mjs` 所需/允许路径规则和归档断言。
- 隔离真实浏览器验收/脱敏证据与最终安装身份不是单测能替代的；最终证据保存到 `.preview/qa-reply-rc5/` 并更新当前 `HANDOFF.md`。结束停掉测试服务并确认原 DSH/端口未受影响。旧 `.preview/qa-reply-rc4/` 只作历史。

## 代码去哪找

| 任务 | 首选文件 |
| --- | --- |
| 唯一回答摘要契约/校验/提示 | `src/reply-checkpoint.ts`、`tests/reply-summary.test.mjs` |
| 唯一答案单元选区/大工具/旧检查点尾部识别 | `src/selection.ts`、`src/engine.ts`、`tests/reply-selection.test.mjs`、`tests/unified-compression.test.mjs` |
| 统一活动入口/轮末/手动审阅/pre-step | `src/engine.ts`、`src/subagent-reply.ts`、`tests/unified-compression.test.mjs`、`tests/sidebar-review.test.mjs`、`tests/subagent-reply.test.mjs` |
| 答案单元派生、路由、调用、预算、分阶段笔记 | `src/summarize.ts`、`src/summary-policy.ts`、`tests/summarize.test.mjs`、`tests/summarize-staging.test.mjs`、`tests/summary-policy.test.mjs` |
| 三层提示词管理 | `src/prompt-admin.ts`、`src/prompt-overrides.ts`、`src/client.js`（`ReshapePromptManager`）、`tests/prompt-admin.test.mjs`、`tests/reply-summary.test.mjs` |
| 配置/live snapshot | `src/config.ts`、`src/control.ts`、`tests/control.test.mjs`、`tests/selection-config.test.mjs` |
| 旧 `TurnCheckpointV1` 只读兼容 | `src/checkpoint/schema.ts`、`src/checkpoint/render.ts`、`src/checkpoint/instructions.ts`、`tests/checkpoint.test.ts` |
| 检查器/安全诊断 | `src/inspector.ts`、`src/diagnostics.ts`、`tests/inspector.test.mjs`、`tests/attempt-diagnostics.test.mjs` |
| 侧栏进度/审阅 | `src/sidebar.ts`、`src/client.js`（`ReshapeSidebar`）、`tests/sidebar-review.test.mjs` |
| 整段上下文预览对比 | `src/context-compare.ts`、`src/client.js`（`ReshapeContextCompare`）、`tests/context-compare.test.mjs` |
| 原文召回 | `src/recall.ts`、`tests/recall.test.mjs` |
| Preset/发布门禁 | `scripts/generate-preset-patches.mjs`、`scripts/verify-release.mjs`、`tests/preset-patches.test.mjs` |
| 上手/架构/状态 | `README.md`、`docs/DEVELOPER_GUIDE.md`、`DESIGN.md`、`HANDOFF.md`、`docs/USER_GUIDE.md` |

## rc.5 已实现重点（2026-12-21）

- 完全统一：只有一个活动契约 `ReplySummaryV1`、一条回答摘要管线、一个自动触发 `agent/turn-stopping`。所有入口（正常轮末、手动候选生成/预览、手动 `/compact`）统一走 `createReplySummaryOutcome`；手动采用已审候选不重调模型。旧的 `createStructuredSummary` 等 helper 不属于活动入口，不要重新接线。
- 答案单元纳入工具证据：最后一个 user/注入边界后的 assistant/tool 连续尾段；无工具只取最终 assistant；带工具包括 tool-call 参数、tool/result 文本/错误、占位。大工具结果 ≥2000（trim 后 UTF-16）可解除 160 的短回复早退；短且无大块工具结果才 `reply_too_short`。排除 reasoning/System/user/注入；不吞旧检查点。
- 已删整轮分支：压力/溢出/模型切换救生、`src/safety.ts`、`agent/request-error` 重试、模型切换监听、`autoSafety`、`pressureThresholdRatio`；`compactIfNeeded` 固定 `null`。旧 `TurnCheckpointV1` 仍可读取/渲染/检查/侧栏只读显示，旧整轮判断保留，但不再生成新整轮检查点。
- 提示词三层仍只追加 ≤4000，但都真实接到唯一管线：structured=回答摘要主提示；repair=回答 JSON 修复；fallback（历史字段名）=分阶段笔记，现在真实追加到小窗口 extract/merge 两种笔记提示，不是纯文本兜底。具体接线与测试见 `src/reply-checkpoint.ts`、`src/summarize.ts`、`src/prompt-admin.ts` 与 `tests/reply-summary.test.mjs`。
- 保留：旧数据只读兼容、只读 `reshape_recall`、同进程子回复摘要回传（父级 pre-step 只改 closing，保留头/source/id/结构）、预览不改上下文、失败不假成功、手动审阅不重调模型、context compare、`auto:false`、不自动动真实 GUI、云优先路由与有界预算。
- 验证：最终 `npm.cmd run verify` 退出 0（231 tests / 231 pass / 0 fail / 0 skipped，release ok `1.0.0-rc.5`，121 archive files）；tgz 字节/SHA-256 与安装身份以 `.preview/qa-reply-rc5/final-delivery.json` / `install-identity.json` 为准（archive=installed=121，逐字节一致）。隔离 preview 真实模型/浏览器验收只覆盖正常轮末自动一次接受场景，手动候选/预览/`/compact` 与 provider 失败/取消/超时仅自动测试；前两次 bare-token 摘要退化与提示词加强保留在 HANDOFF/FINDINGS。rc.4 的 246/125/哈希与 `.preview/qa-reply-rc4/` 是上一轮历史。

## 交付前检查清单（rc.5）

- [x] 版本号已同步到 `1.0.0-rc.5`：`package.json`、`package-lock.json` 两处、`tests/client-bundle.test.mjs` 的 manifest 断言；`package.json#description` 已改为统一回答摘要口径。
- [x] 自动测试当前为 **231 tests / 231 pass / 0 fail / 0 skipped**（`node --test`）；相关文档已改为 rc.5 统一行为，并标明 rc.4 及其证据为历史。
- [x] 最终 `npm.cmd run verify` 退出 0：231 tests / 231 pass / 0 fail / 0 skipped；release ok `1.0.0-rc.5`，121 archive files；日志与最终 tgz 字节/SHA-256/安装身份见 `.preview/qa-reply-rc5/final-verify.log` 与 `final-delivery.json`（以交付文件为准，不写死会随文档变化的字节/哈希）。
- [x] 最终 rc.5 tgz 重装隔离 preview 完成逐文件身份：archive=installed=121 且逐字节一致；真实模型/浏览器验收、范围、两次 bare-token 质量发现、清理/脱敏与默认 Edge incident 记录在 `.preview/qa-reply-rc5/FINDINGS.md`、`verification.json`、`cleanup.json`、`install-identity.json`、`sessions-hash-comparison.json`、`secret-scan.json`。
- [x] README/HANDOFF/DESIGN/AGENTS/CHANGELOG/USER_GUIDE/DEVELOPER_GUIDE 已回填 rc.5 最终结果与证据路径；rc.4 的 246/125/哈希仍仅作历史。

若与本文件冲突的旧说明存在，以当前源码+测试+最新 `HANDOFF.md` 为准，并在同一个改动中更新本文件。

## rc.5 后续开发（未发布）

短于 160 的最终回答带累计达到门槛的工具结果时，若摘要去除首尾空白后与最终回答完全相同，首次输出和格式修复输出均按 checkpoint_invalid 拒绝，保留原文。该规则可能拒绝已经完整的短答，不能识别改写后的事实错误。离线样例见 tests/fixtures/reply-quality.mjs，基线为 9bd9eaf。历史 rc.5 验收数据不代表本次改动。

## 测试鱼与分发制度（2026-12-22）

主鱼是日用桌面 DSH，禁止自动操作。测试鱼是现有隔离 Web preview 的别名，固定使用 `.preview/dsh-home`、preview、127.0.0.1:42531。仅通过 `python scripts/test-fish.py status|start|stop|restart|install|rollback` 管理本工具启动的测试实例，验收后停止，详细限制见 docs/DEVELOPER_GUIDE.md。不得把凭据、一次性 URL、会话或浏览器资料写入仓库。
每天 22:00 上海时间使用 scripts/sync-home.ps1 备份已审核提交至 HomeRepo。周日 22:30 进行发布评审，核对待上传历史、隐私、全量 verify 和相关测试鱼验收，通过才运行 scripts/sync-github.ps1 -ReviewedCommit <已审核完整哈希>。未通过暂缓。不得按日上传 GitHub 或自动发布版本。DSH 派发仅限 Flash，禁止 Pro 回退。

RC6-005 的 reply-cost-v1 仅供本地计量。累计用量包含提取、归并、主请求和修复，流失败也计尝试，不把用量缺失当成免费。只在正式提交并通过持久化检查后计选区缩减。手动采用不重计请求。不得混入检查器、侧栏、模型输入或原文。测试鱼计量命令见 docs/DEVELOPER_GUIDE.md。

测试由 Codex（龙老板）设计用例、对照和通过标准并审核结果。大肥鱼负责准备夹具、执行测试和整理记录。真实模型与宿主测试仅在测试鱼进行。
