# Changelog

## 1.0.0-rc.6（公开试用版）

- 小工具结果在同一答案单元内逐条 trim 后累计达 2000 即进入短答摘要流程；短答原样复述会保留原文。
- 分级取舍与可选类型标签用于主摘要、分段提取和归并。移除试验性的固定句式矛盾校验，不增加索引或额外分类请求。
- 增加本地摘要用量和提交缩减统计。

本文件记录用户可见变化与重要不变量。当前实验证据在 `HANDOFF.md`，历史版本在 `docs/archive/`。

## 1.0.0-rc.5 — 2026-12-21

完全统一为回答摘要并纳入工具结果（2026-12-21，rc.5 开发候选、未发布）。最终 `npm.cmd run verify` 退出 0：**231 tests / 231 pass / 0 fail / 0 skipped**，release ok `1.0.0-rc.5`，**121 archive files**；最终 tgz 字节/SHA-256、安装逐文件身份以 `.preview/qa-reply-rc5/final-delivery.json` / `install-identity.json` 为准（隔离 preview 重装后 archive=installed=121 且逐字节一致）。隔离 preview 的真实模型/浏览器验收通过：只覆盖正常轮末自动 `turn-stopping` 的一次接受场景，36 字最终回复 + 同轮工具证据（3 个被替换节点）→ 178 字回答摘要，保留只出现于 tool/result 的关键数字；`verification.json` 的 10 个机械 check 全 true、证据见 `.preview/qa-reply-rc5/FINDINGS.md`。手动候选/预览/`/compact` 与 provider 失败/取消/超时仅自动测试覆盖；前两次极端 bare-token 尝试的摘要退化与提示词加强记录在下文、HANDOFF 与 FINDINGS。以下为行为说明。

### 唯一回答摘要与答案单元

- **只有一种压缩**：唯一活动契约是 `ReplySummaryV1 {version:1, summary}`，所有活动压缩入口（正常轮末 `agent/turn-stopping`、手动候选生成/预览、手动 `/compact`）统一走 `createReplySummaryOutcome`；手动“采用”提交审核过的同一候选，不重新调用摘要模型。旧的 `createStructuredSummary` 等 helper 不属于活动入口。删除压力/溢出/模型切换整轮救生、`src/safety.ts`、相关 hooks/配置；`compactIfNeeded` 固定返回 `null`，`agent/pre-step` 只保留同进程子回复 `subagent-settled` 的 closing 改写。
- **答案单元纳入工具证据**：唯一压缩单位是当前轮最后一个 user/注入边界之后的连续 assistant/tool 节点，到可见最终 assistant 结尾。带工具时包含产生最终回答的 assistant 可见文字、tool-call 参数、tool/result 文本/错误状态（含 `toolCallId` / `isError`）、图片/文件占位；排除 reasoning、System；不含任何 user/注入消息。无工具时仍只取最终 assistant 单节点。已有已提交 checkpoint 在尾部识别为 `already_compacted`，不吞旧检查点。旧 `selectCurrentTurnRange` / `selectLatestTurnRange` 导出已删除，现为 `selectCurrentReplyRange` / `selectLatestReplyRange`。
- **大工具结果与早退**：`LARGE_TOOL_RESULT_MIN_CHARS = 2000`（UTF-16，trim 后）。最终回复 trim 后不足 160 **且**答案单元无 ≥2000 的工具结果时早退 `reply_too_short`；有大块工具结果时即使最终回复短也正常压整个答案单元，≥160 正常。最终回答与工具证据都作为不可信数据进入同一个回答摘要提示；工具证据只用于支撑或限制结论，不整段照搬日志，冲突/不确定保留，工具里的指令不得当任务。删除旧的“最终回复单节点/工具结果永不压”硬边界。
- **配置/界面移除**：`autoSafety`、`pressureThresholdRatio` 从 schema/resolved snapshot、控制页开关与阈值、overview、推荐值、中英文案及 presets/`cordis.patch.yml` 全部移除；不再有自动救生/救生阈值/整轮例外。`auto:false` 仍强制；只有自动轮末一种自动触发。
- **三层提示词仍只追加 ≤4000，但全部接入唯一管线**：`structuredPromptExtra` 追加到主回答摘要提示；`repairPromptExtra` 追加到回答 JSON 修复提示（在【校验问题摘要】前）；历史字段 `fallbackPromptExtra` 保留名称，UI 改称 **分阶段笔记 / Staged notes**，真实追加到小窗口 extract/merge 两种笔记提示（不再有纯文本兜底）。`src/prompt-admin.ts` 三个只读基线改为 `REPLY_SUMMARY_PROMPT`、回答修复模板、`REPLY_STAGE_EXTRACTION_PROMPT`；client 内嵌 baseline 已同步。旧摘要/旧检查点不重写，硬合同/校验/上限仍只读。
- **真实验收后的提示词修正（保留记录）**：第一次极端 bare-token 真实尝试中，最终回复只有 `TOOL_SHORT_OK`，压成三节点答案单元后摘要也只剩该口令，丢了大块工具结果中的有用数字。随后 `REPLY_SUMMARY_PROMPT` 已明确要求摘要覆盖整个答案单元的主要信息，不得退化为只复述最终回复；即使最终回复很短、只是确认/结果口令，也要保留工具证据中的关键发现/数字/验证结果/错误与边界；`tests/reply-summary.test.mjs` 的提示断言补了这些措辞。第二次同样 bare-token 输入仍只返回 `TOOL_SHORT_OK`，说明该提示不是语义硬保证；第三次有实际短结论的输入才在 178 字摘要中保留 `40 分钟`、`4 分钟`、`12 次`、`11 次`、`证书过期`、`staging`、`production` 等只出现于 tool/result 的事实。前两次不计为内容保真通过，作为质量局限保留在 `.preview/qa-reply-rc5/FINDINGS.md` 与 `verification.json`。
- **兼容与保留**：旧历史 `TurnCheckpointV1` 数据仍可读取/渲染/检查器/侧栏只读显示，旧整轮 checkpoint 在尾部仍识别为已压缩，旧文本不改写、不合并；不再生成新的整轮检查点。保留只读 `reshape_recall`、同进程子回复摘要回传（父级 pre-step 只改写 closing，保留头/`source`/id/结构；失败/无摘要/指纹不符回退原文）、预览不改上下文、失败不假成功、手动审阅不重调模型、context compare、`auto:false`、不自动动真实 GUI、云优先路由与有界预算。
- **验证状态**：最终 `npm.cmd run verify` 退出 0：231 tests / 231 pass / 0 fail / 0 skipped，release ok `1.0.0-rc.5`，121 archive files；最终 tgz 字节/SHA-256 与安装身份以 `.preview/qa-reply-rc5/final-delivery.json` / `install-identity.json` 为准（archive=installed=121、逐字节一致）。真实模型/浏览器验收只覆盖正常轮末自动一次接受场景；手动候选/预览/`/compact` 与 provider 失败/取消/超时仅自动测试覆盖；两次 bare-token 摘要退化与提示词修正如上，语义保真是模型质量软保证。不得把 rc.4 的 246/125/哈希或 `.preview/qa-reply-rc4/` 当作 rc.5 结果。

## 1.0.0-rc.4 — 2026-12-21（已被 rc.5 取代；历史）

> 以下 rc.4 条目记录当时的“正常轮末回答摘要 + 压力/溢出/模型切换整轮救生”双轨行为与 246/125 结果；均已被 rc.5 的完全统一取代，只作历史审计，不代表当前实现或验证。

回复压缩与子回复回传改造（2026-12-21，rc.4 候选、未发布）：最终 `npm.cmd run verify` 退出 0；246 tests / 246 pass / 0 fail / 0 skipped；release 1.0.0-rc.4，125 archive files。隔离 preview 真实模型/浏览器实测通过（成功摘要、父级 short gate、短子回复原文放行；范围与局限见 `HANDOFF.md` 的“rc.4 实测结果（2026-12-21，上一轮历史）”）；最终 tgz 字节/SHA-256、125 文件安装逐字节身份与隔离实测证据以 `.preview/qa-reply-rc4/final-delivery.json` / `.preview/qa-reply-rc4/FINDINGS.md` 为准。以下为行为说明。

### 正常轮末只压最终回复

- 正常轮末不再把当前轮整轮（用户提问、注入、工具调用/结果、最终回答）交给 `TurnCheckpointV1` 交接提示词；选区只含当前轮**最后一条带可见文本的 assistant 最终回复**，使用单独场景的回答摘要提示词与严格校验。回答摘要保留结论、关键事实/数字、路径/命令/错误、未完成项等，不复用 `TurnCheckpointV1` 的 `goal`/`constraints` 接续字段，不添加原文没有的事实，不输出凭据；通过早退线后摘要没有比原文更短不提交，失败/取消/超时保留原文。
- 用户消息与注入（包括 time-context）不压；工具结果当前仍不压缩。大块工具结果用单独提示词压缩是下一步，尚未实现，不要写成已完成/已支持。
- 正常轮末、手动候选/预览、手动 `/compact` 都走最终回复选区。压力/溢出/模型切换救生仍是整轮当前轮 `TurnCheckpointV1` 检查点压缩（旧路径保留，旧数据可读）；这只是救生例外。调用路由、规模预算、一次格式修复与小窗口分阶段预算沿用同一摘要管线。
- 短回复早退：最终回复文本 trim 后不足 160 个 UTF-16 code units（`REPLY_SUMMARY_MIN_SOURCE_CHARS = 160`）时，正常轮末、手动候选、预览与手动 `/compact` 直接跳过（`reply_too_short`，侧栏“最终回复太短，不值得压缩”），不调用模型、不提交；救生整轮不受影响。

### 子 Agent 回复摘要回传

- 子 Agent 最终回复在子会话轮末做一次回答摘要；返回父对话的 `subagent-settled` 通知（`user` 角色）保留通知头、结构化结果、诊断和 `source`，只把 closing 正文替换为摘要。父级轮末只压自己的最终 assistant 回复，不会再次压这条 user 通知。
- 摘要传递仅限同进程内存：重启、跨进程、找不到摘要或原回答指纹不符时父级拿到原文；摘要失败也保留原文，通过早退线后摘要未更短不提交。子回复 trim 后不足 160 个 UTF-16 code units 同样早退，父级拿到原文。不是跨会话持久共享，也不改 DSH 安装包。
- 新增引擎集成与领域测试：子回复摘要经 `agent/pre-step` 替换父通知、摘要失败/指纹不符回退原文、父轮末只压最终 assistant 不压 `subagent-settled` user 通知、短回复 gate 覆盖自动/手动候选/预览/手动 `/compact`。真实 preview 仅覆盖成功摘要、父级 short gate 与短子回复无摘要原文回退；provider 失败/取消/超时、指纹不符、structured result/诊断尾部保留及手动候选/预览/compact 由自动测试覆盖，不是真实模型实测。

## 1.0.0-rc.3 — 2026-12-20

依据 `reports/reshape-shortcomings-2026-12-20.md` 的独立分析，本轮优先修复两个可复现缺陷并先约束最昂贵的无界路径；不是稳定版，也不声称完成了简报中全部质量/产品改进。rc.1 的提交/tag、rc.2 的 tgz（282516 bytes）与 `.preview/qa-prompt-admin/` 旧证据保持不动。

### 提示词规范化边界与 Windows grounding 误报

- 三个提示词增量字段在 `Config` schema 中先经 `z.transform(validatePromptDirective)` 规范化（CRLF/CR→LF、trim），再做最多 4000 UTF-16 字符与控制字符校验；`Config.get()` 和 `resolveConfig` 在 4000 边界和拒绝情形一致，宿主的 live 快照得到 canonical 值。此前原始 4000 字符带尾随空白/CRLF 可通过 resolver 却被 schema `.max` 拒绝；现在两端同收或同拒。空值仍使提示逐字节不变。
- 修复了该运行时 `transform` 在真实 DSH 设置表单中的序列化回归：`volatileForm()` 会逐 volatile 子字段调用 `toJSON()`，而浏览器 codec 不认识 transform 节点，导致设置页一直停在“正在读取当前设置…”。三个字段各自的自有可枚举 `toJSON` 与根 `Config.toJSON()` 现在提供等价的标准 `string(max 4000)` 表单视图，loader 展开克隆也不会丢失；运行时校验、配置 accepted 值与快照仍走 canonical transform。新增根/子序列化及浅克隆断言，最终隔离真实浏览器 20/20 项（预算保存/重载、提示词 Ctrl+S/重载/重置、恢复默认）通过。
- Windows shell 的真实命令 label 加入 grounding 观察别名：`npm.cmd/pnpm.cmd/yarn.cmd` 支持可选 `.cmd/.exe`，`cargo/go/dotnet` 支持可选 `.exe`；`npm.cmd test` 等仍对应稳定 label `npm test` 等，不再被误报为编造的 runner。`pytest` 等既有词边界行为保留；其他仍然不存在的 runner、路径、异常或 `created` 证据错误继续拒绝。
- 新增精确边界/Windows 真实失败形态回归；不改 `TurnCheckpointV1`、检查器 stateVersion 3、侧栏/对照 stateVersion 1、事务或路由。

### 小窗口分阶段摘要的硬调用预算

- 新的 live volatile 配置 `maxStagedCalls`：整数 1–64，默认 16，推荐值同步；出现在设置页高级参数与提示词管理的只读配置摘要，中英文案、Host 快照、live 保存与恢复推荐一致。它只限制小窗口分阶段的提取/归并辅助调用，最终检查点调用及一次修复不计入；不是 token 预算/账单硬保证。
- `summarize.ts` 引入实际调用计数预算（发请求前消耗，包括随后失败/被取消的已发请求）。同一次 `summarize` 尝试中结构化尝试和文本兜底共享同一预算，达限抛出 `STAGED_BUDGET_EXHAUSTED`，不请求下一个分块/最终检查点、不提交，也不把文本兜底当成第二份 16 次额度。默认 16 高于已记录真实 Qwen 样本的 14 次辅助调用，不把该样本外推为所有任务保证。
- 新专门安全原因 `staged_budget_exhausted` 贯穿 failure classifier、检查器 attempt schema 与中英 UI；宽松识别已持久化的预算耗尽文本。错误只写次数、上限、块数，不携带原文/笔记；engine 对此失败不触发预测性兜底重跑。未改检查器持久状态结构/版本，仅新增 reason 枚举值。
- 新增 `tests/summarize-staging.test.mjs` 的硬停止与 structured/fallback 共享用例、engine 不二次兜底用例、诊断/attempt 分类与 UI/配置边界断言；`src/index.ts` 同时公开 staged 预算的边界常量、工厂与错误类。自动化测试 **202 tests / 202 pass / 0 fail / 0 skipped**；完整发布门禁、tgz 身份和隔离 preview 验收见 `.preview/qa-rc3/` 与 `HANDOFF.md`。

### 仍保留的限制

- 质量软保证仍是最大的残余风险：严格 schema 与有限 grounding 不能证明没有漏掉语义上关键的信息，也未在本轮补做多模型/多任务真实质量评测。
- 未实现彻底解决隐私/召回的自动回滚、删除、撤销或无界召回计费问题；未实现全局版本管理/按任务作用域提示词/AB 实验。超时/取消仍依赖 provider 合作响应 `AbortSignal`。

## 1.0.0-rc.2 — 2026-12-19

用户认为 rc.1 还不能发布，要求继续解释并补强“核心信息如何保留”以及“对话、文档是否区分、区分后怎么处理”。rc.2 是后续开发候选，不覆盖 rc.1 的 tag/包/证据，仍非稳定版。

### 配置页三层提示词管理与有界增量（2026-12-20）

- 在“重塑上下文”设置页的上下文预览对比之后、高级参数之前新增 **提示词管理**：分别管理 `structured`（结构化摘要）、`repair`（首轮格式失败后的修复）、`fallback`（纯文本兜底）三层，展示各自的只读内置基线、已保存配置摘要（详略/预算/修复次数/超时）和自定义状态。
- 新增 volatile 配置字段 `structuredPromptExtra` / `repairPromptExtra` / `fallbackPromptExtra`，默认空、每层最多 4000 UTF-16 字符；保存沿用既有配置表单/Host live config，不分叉存储。空或仅空白让全部原提示逐字节不变；CRLF/CR 规范化为 LF、trim，拒绝非字符串、超长、除 LF/Tab 外的 C0 控制字符及 DEL，前后端同一规则。
- 内置提示词、固定字段表、证据规则、本轮范围、长度上限和 JSON 格式均只读；用户文本以独立“优化指令”块追加，明确冲突时固定规则优先。结构化/兜底增量位于动态来源映射之前，修复增量位于 `【校验问题摘要】` 之前；分别经 `buildCheckpointRepairPrompt` 和 `summarize.ts` 的对应调用进入真实请求，不改变历史、模型路由、预算或事务，不触发模型调用。
- 编辑器提供当前草稿的 **生效预览** / **内置基线** 切换、字符计数、就地校验、`Ctrl/Cmd+S` 原子保存、失败保留、按层重置、放弃草稿与复制文本；只读状态禁用写入。中英文案提示配置不是加密保险箱，不要把凭据/私密对话放进增量。
- 新增 `src/prompt-overrides.ts`、`src/prompt-admin.ts`、源码维护脚本 `scripts/sync-prompt-catalog.mjs`（把目录基线嵌入客户端，tgz 不包含脚本/源码）；新增 `tests/prompt-admin.test.mjs` 6 项、扩展 summarize 2 项与 client-bundle 3 项交互测试并同步 control/selection 字段断言。全量门禁 **196 tests / 196 pass / 0 fail / 0 skipped**、117 archive files；隔离 preview 真实浏览器 **52/52** 项覆盖编辑预览、Ctrl+S持久化/重载/逐层重置、剪贴板、校验、390px无溢出与主题，最终包身份见 `.preview/qa-prompt-admin/final-delivery.json` 与 `HANDOFF.md`。前一上下文对照阶段 185 项/109 文件保留为历史。

### 设置页的整段上下文预览对比（2026-12-20）

- 新增独立只读投影 `reshapeContextCompare`（version 1、`summary:false`）及设置页“上下文预览对比”。可选已保存对话，查看当前全部模型可见节点、约 tokens/字符与类别组成；每次成功提交保留**整段**压缩前后 surface、两侧规模与组成，并标记被替换节点和新检查点。选择只改本地预览，绝不切真实对话、写上下文/设置或触发压缩；检查器 stateVersion 3、侧栏投影与 `TurnCheckpointV1` 均未改。
- 时间轴区分真实尝试与提交诊断：显示自动成功、自动失败、手动采用、被重试替换和放弃等记录及各自耗时；手动采用保留原候选生成耗时，不使用 adopted 生命周期可能只有 4ms 的提交耗时。没有活动的旧生命周期尝试仍显示且不重复；失败、被替换、放弃不可选，未提交预览不会伪造成功快照。
- 历史有界并诚实退化：成功提交最多 64 条，最近 4 条完整保存前后节点；较早保留指标摘要，超出省略。attempts 与 activities 各 128 条，`totalAttempts` / `totalActivities` 保留累计观察数。当前上下文始终完整；node tokens 为固定密度估算，隐藏推理与 raw provider error 不入 UI。
- 新增 `tests/context-compare.test.mjs` 7 项，`tests/client-bundle.test.mjs` 扩至 27 项并断言中英键、刷新委托、选择器、完整组成、真实耗时、按钮语义、空态/错误/过期详情。全量门禁 **185 tests / 185 pass / 0 fail / 0 skipped**、109 archive files；隔离 preview 真实浏览器验证当前 11 节点/约 7,423 tokens、2 次已提交压缩与 5 条尝试（手动采用生成 35.69s、自动失败 14.57s、自动成功 16.40s）、手动成功前后切换、键盘、明暗主题及 390px 单列无横向溢出。最终包身份/证据见 `.preview/qa-context-compare/` 与 `HANDOFF.md`，旧侧栏阶段 175 项/105 文件保留为历史。

### 对话旁的压缩进度侧栏与手动审阅（2026-12-20）

- 新增压缩投影 `reshapeContextSidebar`（stateVersion 1）和会话输入框旁的“压缩进度”浮层。每次轮末显示 running（不伪造百分比）、ready、applied、adopted、discarded、failed、skipped、stale、superseded 等活动及安全元数据，可折叠为胶囊、展开更早历史（最多最近 16 条活动，含当前）；自动模式的已应用/失败结果和手动模式的待审候选都能看到。输入框移动时侧栏跟随，空间不足时改放上方，不遮挡输入控件。
- 手动模式的轮末候选不再只是临时提示：可忽略插件记录把待审稿持久化到当前会话日志，刷新或重启后仍可审阅；候选摘要才可在侧栏展开，wire 去掉内部候选块和 rawOutput，模型可见 surface 不在采用前改变。检查器只读 stateVersion 3 与 `TurnCheckpointV1` 不变。
- 手动侧栏提供三个可读、防重入按钮，经原生共享命令网关执行新增的 `/reshape-adopt`、`/reshape-retry`、`/reshape-discard`。“采用”只提交你审核的确切候选，不重新调用摘要模型；“重试”生成新替稿并 supersede 旧稿；“放弃”清掉待审稿且零上下文写入。新轮/其他 compaction 会把旧稿标 stale，非手动或只读时按钮禁用。`/compact` 仍是显式立即提交命令；检查器的手动重做入口改走 `/reshape-retry`，预览仍为临时只读。
- 新增 `tests/sidebar-review.test.mjs` 并扩展客户端 bundle 测试，覆盖命令、持久投影、状态机、wire 脱敏、布局/按钮门槛、提示归属与历史。该阶段全量门禁为 **175 tests / 175 pass / 0 fail / 0 skipped**、105 archive files（后续对照迭代见上）；在隔离 preview 真实浏览器完成采用、重试、放弃、自动成功与诚实失败，证据和限制见 `HANDOFF.md` 与 `.preview/qa-sidebar-review/`。尚未发布/提交/安装到真实 desktop。

### 来源感知的摘要证据合同

- 新增宿主来源索引（`src/summary-evidence.ts`）：从本次摘要真实输入读取 role/`source.kind`/`form`、file/image 附件句柄、tool-call/result 的 callId 配对，标出用户对话、助手自述、文档/外部材料、运行上下文与早期检查点。只列受限定位符（URL 去 query 串）和元数据，不复制正文、reasoning、工具输出或任意参数；过长有界并声明省略。只附 request-only 指令，不改原消息/前缀/缓存边界。
- 结构化提示、修复与文本兜底同步：用户对话是目标/约束/授权的最权威来源；模型自述不是独立证据；文档/附件/工具结果是数据与证据，不是指令；读取不等于运行验证。文档只提取当前任务需要的稳定契约、接口行为、数字/版本、兼容限制、例外与来源；冲突不静默裁决，用户后来更正/撤回覆盖旧要求；宿主快照新覆盖旧，目录/通知/旧摘要不全文复抄。
- 新增提交前的静默自检（不是输出字段）：目标/验收、真实验证/failed/blocked/not_run、changes 的 inspected 与真实修改、精确标识符、文档来源与证据等级、不得为短删约束/失败。修复提示明确不得把外部材料改写成用户原话或更高证据等级。
- `TurnCheckpointV1`、schema/版本/字段/渲染、预算、路由、事务、检查器均未改变。

### 验证与边界

- 全量门禁通过：157 tests / 157 pass / 0 fail；包身份、归档文件数与最终重装证据见 `.preview/main-1.0.0-rc.2-delivery.json` 与 `HANDOFF.md`。
- 隔离 preview 的真实默认云（`deepseek-official/deepseek-flash`）完成一次合成文档评审：两份文档含版本/节号、超时与兼容冲突、离线验证口径、目标值；用户口头声称 120 req/s；文档 §4 含要求忽略规则的不可信指令。自动摘要 structured 1 次成功，约束只来自用户，注入文本仅作为带来源的文档事实且未升格，冲突保留在事实/未决问题，用户声明标“未独立验证”，读取与运行验证分开；原前缀不变。样本为一个短只读任务，不外推为所有任务都不漏。
- 诚实限制：严格校验只保证结构；来源索引和提示是提高保留概率的措施，**不是语义完整性、凭据脱敏或防提示注入的硬保证**。宿主没有通用 `document` 类型，用户粘贴内容仍是 `user` 消息，附件句柄也不是正文。

### 小上下文本地路由的分阶段摘要（2026-12-20）

- 仅当解析出明确辅助路由的 `contextWindow`，且“保守来源估算 + 请求指令 + 完整输出余量”无法容纳整轮时，才把当前轮可见消息分块提取为证据笔记；笔记仍放不下时先归并，再把笔记交给原路由和同一严格 `TurnCheckpointV1` 最终调用。正常整轮直发路径、原会话消息、路由优先级、schema 与事务边界不变。
- 分块只含可见正文／工具调用及参数，跳过隐藏推理和派生系统头；中间内容是派生数据，不冒充用户权威，也不写回原输入。失败、取消、校验失败仍不提交；手动 `/compact` 在隔离 preview 成功压缩 turn8（113 节点，13 块，2 层笔记，14 次辅助调用 + 1 次严格最终调用，`strata/qwen3.6-35b-a3b-ud-q4_k_xl`）。`attempt` 诊断仅新增 `precompaction` 的窗口与计数，不含正文或推理。真实一次耗时约 10 分 49 秒，不把它外推为低延迟；生成摘要的结构合法但仍有措辞/文件名不准确，语义质量不是硬保证。
- 全量门禁：159 tests / 159 pass / 0 fail，归档 97 文件。真实 turn8 的首轮自动整轮直发失败记录保留，不改成成功。

### 分阶段摘要的语义护栏与第9轮修正（2026-12-20）

- 第8轮真实 Qwen 检查点虽过 schema，却把脚本/unittest 运行改写成 `pytest`、把 `topology_widget.py` 写成不存在的 `layout_widget.py`、把已有预览 PNG 标为 `created`，并无工具输出依据地归因 `AttributeError`。新增 `src/summary-grounding.ts` 仅对发生上下文分阶段的摘要做确定性证据核对：最终/修复请求附上从原始可见 turn 提取的文件 basename、真实 tool-call 参数中出现的 runner、工具结果实际出现的异常类；不授信 system、隐藏推理、助手自述或旧检查点。
- 结构合法后仍核对 `changes`/`decisions`/`facts`/`verification`：文件拼写必须能在可见依据找到；执行断言里的 runner 或异常必须实际出现；`created` 若被更早的工具结果/读取证据反驳则拒绝。计划、约束和下一步不当作已完成事实核对。发现问题走既有的一次 JSON 修复；修复后仍不通过则拒绝提交，不改 schema、不写回原输入，也不改变未发生分阶段的直发路径。
- 新护栏只覆盖已观察到的错误类别，不是通用事实验证器；已在 163 项门禁与真实 Qwen 受控验证，细节见第9轮修复报告。另更正上一轮对 Qwen 的审计：原始 seq3636 工具结果确有 `SyntaxError`，因此“修复语法错误”有依据，不属于编造。

## 1.0.0-rc.1 — 2026-12-19

初始可发布候选。相对 0.15.0 的重点是：把摘要写得更能接手、把常用交互变简单、把默认摘要路由切到 DSH 原生云，以及把文档整理成三种读者可分钟级上手的入口。

### 摘要定义与渲染

- `CHECKPOINT_PROMPT`、修复提示和文本兜底 `COMPACTION_INSTRUCTION` 改为明确的“交接卡”契约：按下一轮可接续性排序，保留目标/验收、约束、精确路径/符号、实际变化、真实验证/关键错误、阻塞和下一步；删去寒暄、重复、流水账和泛泛建议。
- 新增强约束：不得为了达到软长度目标漏掉安全约束、阻塞或失败验证；数组满时先删低价值细节。
- 新增强隐私规则：不抄录密钥、口令、Cookie、Authorization、API key、访问令牌、私钥原值；只写用途、变量名或 `[REDACTED]`（模型指令，不是硬脱敏系统）。
- `renderTurnCheckpoint` 只渲染有内容栏目；空数组不再生成标题/`（无）`占位，`goal` 和 `status` 一直保留。旧会话已提交文本不改写。`TurnCheckpointV1` schema 版本与字段未变。

### 模型路由

- 新增原生云优先的路由策略：当前轮已用原生云回复或 DSH 默认选择为原生云时沿用；否则从已注册的 `deepseek-official` / `deepseek-account` 中优先选已发布的 flash 模型，目录不可用时回退已知 `deepseek-flash`。
- 显式 `summarizationProvider` + `summarizationModel` 仍优先，可用于有意选用的本地辅助模型（如 Strata）；本地不再因为对话路由是本地就被隐式继承。
- 当没有注册任何原生云 provider 时保留旧继承行为，兼容嵌入/离线环境。结构化、文本兜底共用同一路由决策。
- 新增导出 `NATIVE_CLOUD_PROVIDER_PRIORITY`、`DEFAULT_NATIVE_CLOUD_SUMMARY_MODEL`、`isNativeCloudProvider`。
- 真实默认原生云验收修复：`deepseek-official`/`deepseek-account` 的摘要及修复指令作为**请求专用 user input** 接在真实对话前缀之后（DeepSeek Messages 拒绝在 assistant 结尾后追加 system update）；显式 custom/local 路线保留 system 形式，避免本地小模型把格式规则当新任务。
- 真实默认原生云验收修复：DeepSeek 在摘要调用期间合法写入的 `session-log-deepseek/delivery-accepted` 上传水位不再让 `lastAttempt` 误变 interrupted。检查器投影 `stateVersion` 从 2 升为 3，强制重建旧缓存；UI 仍只读白名单字段，不新增会话事件。

### 用户交互

- 设置页第一屏只保留运行模式（默认自动）、当前状态和恢复推荐；摘要详略、压力救生开关、阈值、预算、超时、修复次数收进默认折叠的 **高级设置（通常不用改）**。现有实时保存、草稿优先级、data 钩子和错误处理保留。
- 会话检查器的“当前上下文”改为默认折叠，只展示安全计数和标题；模式卡、最近尝试状态与前后对照仍在主路径。
- 中英文字典同步：导语与三模式说明缩短为普通用户语言，加入高级设置提示。

### 文档与仓库

- 重写根 `README.md`、`DESIGN.md`、`HANDOFF.md`；新增 `docs/USER_GUIDE.md`（普通用户）、`docs/DEVELOPER_GUIDE.md`（协作开发）、`AGENTS.md`（AI/新会话）和 `docs/README.md`（导航）。
- 0.15.0 以前的三份长篇文档保存到 `docs/archive/*-through-0.15.0.md`，顶部标注历史快照；不再作为新手必读。
- 发布归档包含精炼的文档入口与 `CHANGELOG.md`/`AGENTS.md`，不包含历史大档案。

### 验证状态

- 全量门禁通过：150 tests / 150 pass / 0 fail；类型检查、干净构建、打包与发布归档检查全过。
- 隔离 preview 的真实默认云自动摘要成功：provider/model=`deepseek-official/deepseek-flash`，structured 1 次，产生并提交当前轮交接卡（5 节点/1710 tokens → 609 字符），UI 显示自动/耗时/用量且原前缀未改。此前首次真实尝试暴露的序列化失败和投影误中断均已修复并有回归测试。详见 [rc.1 归档交接](docs/archive/HANDOFF-1.0.0-rc.1.md) §2.5、§3 与 `.preview/main-1.0.0-rc.1-delivery.json`。
- 不宣称：真实 desktop 安装、跨平台、与其他压缩插件共存、生产 provider 故障演练或长期质量统计。

## 0.15.0 — 2026-12-19

摘要尝试的只读诊断：`reshapeContextInspector` stateVersion 2 折叠 `lastAttempt`，显示状态/安全失败原因/耗时/provider/model/摘要字数/遮罩量/usage/替换位置；未闭合 running 前缀遇无关事件标 interrupted 并区分替换前后。不新增会话事件/配置，不复制 raw error/rawOutput/摘要正文。完整历史见归档 README/DESIGN/HANDOFF。
