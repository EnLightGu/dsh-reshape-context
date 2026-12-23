# 历史快照：reshape-context 插件设计 v0.15.0

> 本文件是重构文档前的原文快照，仅供追溯；其中的路径、限制和待办是 0.15.0 当时状态。
> 当前入口请回到根目录 [README.md](../../README.md)、[DESIGN.md](../../DESIGN.md) 与
> [docs/README.md](../README.md)。

> 整理说明（2026-12-18）：为了简化仓库，开发期的 `docs/` 与 `scripts/probes/`
> 已删除，原文中这些路径只作历史记录引用。当前已验收范围、已知缺口和下一步以根目录
> [HANDOFF.md](./HANDOFF.md) 为准；DSH 接口以安装版源码和 `dsh-doc` 的文档为准。

> **0.15.0 增补（2026-12-19）：最近一次摘要尝试的持久可见诊断与中断前缀。**
> 本版不新增 DSH 事件、schema 字段或配置，不改 `TurnCheckpointV1`、摘要预算/提示、
> 选区、提交协议或 0.14.0 的 `reshape_recall`。它只扩展只读 inspector 折叠和浏览器
> 检查器，并把投影 `stateVersion` 从 1 升为 **2**（DSH 因而从 committed 日志重放新形状）。
>
> 1. **`lastAttempt` 数据形状。** view 在原有 `surface/lastCompaction/totalCompactions/
>    pending` 外增加 `lastAttempt: InspectorAttempt|null`。字段限定为：`compactionId`、
>    `trigger:'automatic'|'manual'|'unknown'`（start 的 `turn` 为数字/`null`/缺失）、
>    `status:'running'|'succeeded'|'failed'|'interrupted'`、`startedSeq`、`startedAtMs`、
>    `finishedSeq`、`elapsedMs`、`reason` 枚举、`timeoutMs`、`provider`、`model`、
>    `summaryChars`、`shadowedTokens`、`shadowedNodes`、`maxTokens`、
>    `usage:{inputTokens,outputTokens,totalTokens,cacheReadTokens}|null`、`replacementSeq`。
>    时间/tokens 取已持久 compaction 事件的顶层 `time`、summary 元数据与数值 usage；
>    缺失保持 `null`。不吸收 `rawOutput`、reasoning、`source` payload、命令文本、任意
>    usage 扩展字段或带业务含义的原始错误正文。
> 2. **折叠规则。** `compaction/start` 新建 running（手动 turn:null、自动数字、缺省
>    unknown）；`compaction/summary` 填补 provider/model/摘要字数/shadowed 数与 usage，
>    但尚无 replace 时只保留 pending，不改 `lastCompaction`；紧随的成功 summary replace
>    记录 `replacementSeq` 与已提交对照，`compaction/end` 才转 succeeded 或 failed。
>    失败由纯函数 `classifyAttemptError` 归类为 timeout/cancelled/summary_truncated/
>    summary_not_smaller/changed/busy/checkpoint_invalid/summary_failed/failed；timeout
>    另解析 `after <n>ms` 成数值，绝不投影原文。结束 elapsed 为 end.time-start.time
>    的有限非负差；无时间则 null。错误结束不制造 `lastCompaction`。start 在无错误
>    `compaction/end` 后也可成功（即使没有 summary 元数据），客户端文案区分是否
>    有 replacement 记录。运行中若出现任何其它无关持久事件（含晚轮/seed 事件），
>    或出现无法闭合该 summary pending 的 replace/append，旧 running 变为
>    `interrupted`，保持已记录字段且不伪造 finishedSeq/end。新 start 覆盖为下一次尝试。
> 3. **中断不是回滚或事务保证。** `interrupted` 且无 `replacementSeq` 表示未观察到替换，
>    客户端说明原文保留；已有 `replacementSeq` 表示 replace 已持久但缺正常收尾，客户端
>    必须明确检查点已进入 surface、不可当作干净提交。本投影不写回、不调用 vendor
>    recover、不改变真实 surface。会话 JSONL torn-tail 的解析/恢复由安装的 DSH Session
>    负责，本插件只对成功交给 projection 的已读事件做确定性折叠；不会宣称修复了
>    宿主文件恢复。完整前缀枚举（start、+summary、+replace、+end）与替换前/后中断有
>    `tests/attempt-diagnostics.test.mjs` 回归。
> 4. **客户端可见性。** `ConversationToggle` 的检查器在模式卡后、对照前显示
>    “最近一次摘要尝试”卡，`data-reshape-last-attempt` 暴露状态；空态也有说明。
>    成功卡显示触发、elapsed、摘要路由、摘要字符数、遮罩 token/节点、四项数值 usage；
>    失败按白名单显示安全原因和可选 timeout 数值，不渲染原始错误；运行/中断按是否已写
>    replacement 给出不同说明。CSS 只用现有主题 token；中英文词典齐全；只显示本会话
>    当前 projection，不持久保存 UI 状态，也不声称覆盖未进入事务的 skipped/preview。
> 5. **测试与边界。** 原有 inspector 成功/身份/截断行为保留并补真实生命周期顺序；
>    新投影测试覆盖 success 数值、600049ms 超时分类与 300000ms 解析、隐私哨兵、
>    所有失败 reason、无 start 的 summary/end、四前缀重放和稳定 interrupted；
>    client 单测覆盖空、运行、成功、失败超时、替换后失败/中断与无 replacement 成功。
>    不新增 summary 调用或模型成本。真实隔离 preview 验收与仍有限制见 HANDOFF §5；
>    0.14.0 的 138 项当时基线保留在下一节。

> **0.14.0 增补（2026-12-19）：显式、只读、被检查点遮罩原文的召回工具。**
> 这项增强把 §6 最有价值的后续方向落成一个模型工具 `reshape_recall`；不改
> `TurnCheckpointV1`、摘要提示/预算、三模式、选区、事务提交或 0.13.0 的 inspector
> 投影。能力定义在 `src/recall.ts`，主 engine 用 `ctx.get('tools')?.register(...)`
> 在共享 control 拥有者的构造分支注册一次；`tools` 缺失的测试/轻量宿主容忍跳过，
> registration 返回的 disposer 交给 `ctx.effect`。`@deepseek-ai/dsh-tools` 是已有 DSH
> 版本 `0.3.0-rc.4` 的可选 peer/dev 元数据，安装后的真实加载见 HANDOFF §5。
>
> 1. **只有实际成功遮罩的可见消息可召回。** 识别握手与 inspector 一致：
>    `compaction/summary` 之后**紧邻**一条 `category:checkpoint` 的
>    `surfaceOp.replace`，才把该 summary 的 `shadowedSeqs` 加入成功集合；其它事件
>    （含失败 summary 后的 end 或无 summary 的裸 replace）立即断掉待定握手。并集去重、
>    稳定保留遮罩顺序；排除当前 `agent.session.surface.nodes`、缺失 seq 和
>    `system/checkpoint/other` 类别，只允许 `user/context/assistant/tool` 中可见字符数
>    大于零的节点。checkpoint 正文、失败摘要、预览候选、命令日志和未压缩当前消息均不在内。
> 2. **完整可见文本，不是隐藏推理或 provider 原包。** `inspector.ts` 新增
>    `fullInspectorVisibleText(event)`：与 inspector 节点共用 `displayText` 的块语义，
>    但传 `Number.MAX_SAFE_INTEGER` 取消 6000/16000 展示上限，仍只返回可见投影。
>    `text` 块按原样拼接（注意多块之间没有人为分隔符，既有 inspector 语义），image
>    是 `[图片]`，tool-call 是 `\n[工具调用 name] arguments` 的可见描述，其它有 text 的
>    块加类型标记；`reasoning` 只累计 `hiddenReasoningChars`、绝不输出，也不读
>    `rawOutput`/source payload/secret。因此“原文召回”保证的是存储消息的完整**可见
>    呈现文本**（例如真实 user seq8 的 639 字符逐字一致），不是 provider wire JSON、
>    图片二进制或隐藏思考。空可见文本节点（如只有 reasoning）不建立条目。
> 3. **有界发现，显式按 seq 分页读取。** 无 query/seq 返回 `kind:index`：
>    `{total,entries,hasMore}`，每项含 seq/category/sourceKind/chars/
>    hiddenReasoningChars/matchCount(0)/excerpt；最多 20 项，excerpt 核心切片最多 240
>    字符（溢出时前后可加省略号，最多 242）。`query` 去空白后按字面量、大小写不敏感搜索完整可见文本，
>    最长 200 字符；返回 `kind:search` 的 `totalMatches`（节点数）、全部匹配总数
>    `matchCount`、有界前 5 个摘录和 `hasMore`。`seq` 精确匹配后 `kind:read`，`offset`
>    默认 0，以 UTF-16 code unit 每次最多切 `4000` 字符，返回
>    `returnedChars/nextOffset/hasMore/text`；末尾 `nextOffset=0`、`hasMore=false`。
>    不存在 seq 是 `kind:not_found`（total 为全部可召回数）。不提供任意时间线 dump、
>    自动注入或“恢复全部”。
> 4. **schema 与失败语义。** `defineTool` 仅声明可选的 query(string)/seq(integer)/
>    offset(integer)，无必填；输出是严格 `oneOf` 的四个对象（每个
>    `additionalProperties:false`），`render(args,value)` 转成单 text 块，明确索引/
>    摘录非当前上下文、如何继续翻页、隐藏 reasoning 永不返回。`execute` 先校验：
>    offset 非负且只能与 seq；seq 必须是整数；非空 query 不能与 seq 同用；
>    raw query 不超 200；缺 agent/取消会抛出普通 Error（工具失败，不终止 turn）。
>    返回文本只来自已存的可见原文元数据，不编造命中。`isConcurrencySafe:()=>true`，
>    不覆盖 host，也不设 deferLoading。
> 5. **只读确实不等于零会话成本。** 单次执行仅 `await agent.session.readEvents()`，以
>    `agent.session.surface.nodes` 排除当前可见节点，在 await 前后
>    `exec.signal.throwIfAborted()`；无 append/commit/flush/replace/LLM/配置写入。
>    但 DSH 和任何模型工具一样把 `tool/call` 和 `tool/result` 追加到当前新轮并作为
>    普通 tool 消息交给下一 step，所以返回的原文会进入**新轮上下文**、消耗 tokens。
>    它不会恢复旧节点、回滚/合并 checkpoint 或把原历史换回 surface。文档/提示不可
>    把“只读现有状态”误写成“零日志/零上下文成本”。
> 6. **验证。** 本版新增 `tests/recall.test.mjs` 11 项：真实形状的 summary→replace
>    成功/失败握手、类别与 active 排除、隐藏 reasoning/rawOutput/旧 checkpoint 不泄漏、
>    完整 6000+ 字符分页重建、搜索大小写/计数/摘录上限、index 20/search 5 的截断、
>    not_found、defineTool 的 schema/render/execute、非法参数/取消与主 engine 只注册
>    一次（follower 在 `ctx.isolate(['compaction'])` 共享但不再注册）。源码总计 **138
>    项**通过。真实隔离 preview 中 DeepSeek Flash 按提示真实完成 index→search→read
>    三次调用、639 字符原文逐字一致且最终回答正确；全程 preview 模式无新摘要/检查点，
>    旧 seq23/53 checkpoint 仍在，隐藏 reasoning 与 rawOutput 未返回；同时如实记录
>    DSH 正常追加的 13 个 append、system 刷新 replace 与约 3555 返回字符。证据见
>    HANDOFF §5 的 0.14.0 小节。

> **0.13.0 增补（2026-12-19）：显式三模式、严格预览、上下文对照投影。**
> 0.13.0 不改变 `TurnCheckpointV1`、摘要提示/预算、当前轮选区或 DSH compaction 事务。
>
> 1. **模式是权威字段。** `COMPRESSION_MODES = auto | manual | preview`，默认 `auto`，
>    `mode` 缺失才从旧 `enabled` 迁移（true→auto，false→manual）；存在时必须是合法值，
>    不再被 enabled 覆盖。`resolveConfig` 把 `enabled` 派生为 `mode==='auto'`，因此旧
>    pre-step / 救生 guard 只看 derived enabled，手动仍有 `compactNow` 服务。control
>    snapshot 增加 `mode` 并保留派生 `enabled`，同时带上显式
>    `summarizationProvider/summarizationModel`，让 preset follower（尤其真实
>    `/compact` 的 manual 事务）与宿主 primary 使用同一条摘要路由；两个 UI 通过同一 form
>    写 mode，同时写 enabled 镜像；发布 patch 和五个 preset 显式写 `mode:auto` 与
>    legacy `enabled:true`。
> 2. **各模式边界。** `auto` 保留轮末、autoSafety 压力/模型切换/overflow 和显式
>    `/compact`。`manual` 跳过全部自动触发（日志 reason `disabled`），用户通过检查器
>    或 `/compact` 走原 `compactNow` 提交。`preview` 也跳过自动触发（reason
>    `preview_only`），`compactNow` 在事务入口拒绝并记 skipped；只由新增
>    `previewNow(agent, signal)` 产生候选，`mode !== preview` 时返回 skipped。预览在
>    `agent.runMaintenance` 与组合 AbortSignal 内执行，忙时和提交路径互斥。
> 3. **dry-run 是同路径而不是复制摘要提示。** `previewSurfaceRegion` 调用 vendor 的
>    `validateSurfaceRegion`、`prepareCompaction` 与 `summarizeCompaction`（fake
>    compaction/source ids、无 recover：把 recover 换成恒 false，避免其它插件副作用），
>    复用选区、system 前缀、预算 observer、结构化校验/一次修复/文本 fallback 和
>    framed shrink 检查。它只读 session/surface 返回 `PreviewCompactionResult`
>    （shadowed seq/token、framed count、checkpoint message）；绝不 append、commit、
>    flush、replace 或调用 ctx.recover。候选文本是结果字段，不保存为可应用缓存；
>    切到手动必须重新生成/提交。`/reshape-preview` 是主 engine 构造时注册一次的
>    command，与 `/compact` 一样经 DSH durable command log：真实请求会追加
>    `command/run` 和 `command/done`，且 `command/done.data.text` 含完整候选。故预览是
>    **上下文/压缩事务的只读 dry-run，不是零会话事件**；这些命令记录没有 `surfaceOp`，
>    不进入模型上下文或 inspector projection。UI 只在 React state 保存候选，刷新即失。
>    成功文案必须同时说明上下文未改、命令和候选已记日志，不能声称“没有写入任何内容”。
> 4. **只读 inspector projection。** key `reshapeContextInspector`, stateVersion 1,
>    summary:false；折叠 committed `session/event`，不读 provider 原始响应，不写回 session。
>    view 为 `{version:1,surface:InspectorNode[],lastCompaction:InspectorCompaction|null,
>    totalCompactions,pending}`。Node 有 seq/category/sourceKind/chars/text/truncated/
>    hiddenReasoningChars/blockTypes；类别 system/user/assistant/tool/context/checkpoint/
>    other。当前 committed message 仅取可见 text 摘录（节点 6000 字符、summary/checkpoint
>    16000，明确标记超限并保留原始 chars）；reasoning/tool-call 只提取可见描述或计数，
>    **不复制 reasoning 内容、rawOutput、source payload 或 secret**。
>    `compaction/summary` 保存 pending（kind summary、shadowedSeqs/token、provider/model、
>    compactionId/summarySeq）；紧随的 replace 捕获替换前精确 surface 节点和 after
>    checkpoint，成为 lastCompaction。按 shadowed seq 或 replace 的 surface 位置解析；
>    不能用裸 seq 过滤，因为续跑会用新 seq replace 旧 system head。无关事件清除 pending；
>    prune 不改 lastCompaction；后续事件不覆盖已保存对照；只有 summary replacement
>    才递增 totalCompactions。注册在主 engine 的共享 control 分支，preset-level 被动
>    engine 不重复注册；dispose 释放 handle。
> 5. **客户端展示与失败语义。** 主设置页保留 accepted 快照/草稿/拒绝/焦点/卸载保护，
>    增加三个互斥单选和 dirty 阻止说明，推荐恢复同时写 mode+legacy enabled+autoSafety。
>    输入栏入口改为模态 dialog：显式模式、当前 mode 的操作区（auto 只提示；manual
>    才可 apply；preview 才可 request preview）、错误/警告/成功 live region、两列 before
>    vs after 或 preview 候选 vs 当前 surface、以及当前 surface 的 details 列表。
>    所有动作同步锁防重入，命令结果先验证 `{kind:'success',text}` 才显示候选；拒绝、
>    网络错、未知结果、未生成候选都保留对话框并显示可读状态，不乐观伪报成功。
>    `contextPressure` 仅用于当前压力数字；客户端不重新折叠 committed events。
>    预览文本在 React 内存且切模式/成功后清掉，不进入持久化，不存在过期候选应用问题。
> 6. **验证与限制。** 新增 control/config 模式及迁移、manual/preview 不调用 LLM、
>    explicit apply、dry-run 事件签名不变、失败/非预览拒绝、command 单次注册及只读文本、
>    inspector schema/折叠/裸 replace/prune/截断/隐私，以及客户端模式/操作/对照/失败状态
>    回归；总计 **127 项**通过（含 Portal hook 必须返回并挂载组件的回归）。投影是展示性摘要，不是独立审计或可逆备份；截断节点
>    只能看摘录。真实浏览器/隔离 preview 的最终包记录与仍存限制见 HANDOFF §5。

> **0.12.0 增补（2026-12-19）**：真实 Strata/Qwen 本地压缩把 JSON 格式要求、修复动作
> 和结构自检写进了检查点，并把用户陈述放进了【已核实】。根因是检查点提示原先被
> 追加成最新一条 `user` 消息：小模型会把它当作“本轮用户任务”，而不是读取上方真实
> 对话。现在 `summarize.ts` 用 `createSystemMessage(prompt)` 把初始/修复提示作为末尾
> `system` 消息，原会话前缀原样保留；提示同时明确 facts 的来源规则，要求仅用户陈述
> 支持时标注“用户陈述（未独立验证）”，passed 仅指实际执行过的项目验证。渲染标题由
> 【已核实】改为【事实与来源】，避免固定栏目标题暗示独立验证。成功 trace 另记
> `initialIssues`、`finalIssues`、`rawOutputChars` 三个非内容计数。schema 字段/验证
> 规则、预算/修复次数、引擎状态机、选区、事务和配置不变；不改会话持久化结构。

> 状态：v0.4 撤回 v0.3 的「每轮全量滚动压实」主线；P1 核心原型已按本设计落地。
>
> **0.2.0 增补（2026-12-18）**：P1 核心原型之上加入初步交互控制页（设置 →「重塑
> 上下文」，插件详情页也有同一面板）：实时开关 + 参数表单 + 校验/反馈。技术路径与
> 边界见 §5.2。前文「没有 UI / 不做 UI」描述的是 P1 核心原型的范围，不代表 0.2.0。
>
> **0.3.0 增补（2026-12-18）**：P2 初版已实现——只在当前轮的 `agent/pre-step`
> 压力/模型切换保护、`agent/request-error` overflow 最多一次重试、共享
> `autoSafety` 与可配 `pressureThresholdRatio`；多个 engine 共享 retry/事件认领，
> 摘要超时/取消后复查 signal、不提交 replacement。实现补充与真实验收记录见 §7 P2
> 「实现结果」和 [HANDOFF.md](./HANDOFF.md) §5。它仍不是完整 v1。
>
> **0.4.0 增补（2026-12-18）**：只改交互入口，不改压缩/救生语义。对话输入栏
> `conversation.input.left` 增加共享 `enabled` 的紧凑 `role="switch"`；插件页
> `plugins.tab` 增加本地化「重塑上下文」标签并复用完整设置页。`npm test` 通过
> **76 项**（新增开关交互/可访问性与四槽位注册测试）；隔离 preview 实测标签入口、
> 对话开关关闭写盘、刷新保持、插件页同态及反向开启同步。入口细节与验收见 §5.2 和
> [HANDOFF.md](./HANDOFF.md) §5。**后来确认 `plugins.tab` 是目录/发现页标签；0.6.1
> 已撤销本插件的该注册，只保留下面的标准配置入口。**
>
> **0.4.1 增补（2026-12-18）**：P11 真实开发的 89-step / 163605-token turn 暴露了
> 摘要被推理耗尽输出而 `MAX_TOKENS` 截断（0.4.0 双实例均失败）。摘要 primary/repair/
> fallback 现在选 `ctx.llm.resolveModelInfo()` 声明的最低推理档，并用当前配置的
> `maxOutputTokens`；随包默认从 1600 提高到 8192。fallback 改为本地
> `createTextFallbackSummary`（共享同一 route/预算），不再调 `super.summarize`。
> 0.4.1 已对同一真实轮用 `/compact` 成功重压（19%→4%，`json_repair`）。同一会话
> 下一自然轮曾遇到账号 402（保留为历史）；随后经 DSH 会话内路由切换，把工作拆成
> 三个真实短轮，自动 `turn-stopping` 连续 3 次结构化首次成功、旧 checkpoint
> 逐字节不变。自动轮末与跨轮保留的新版真人复验已补齐。见
> [HANDOFF.md](./HANDOFF.md) §5。
>
> **0.4.2 增补（2026-12-18）**：只补轮末多实例去重。DSH 的 `dispatch.serial`
> 把同一个 `agent/turn-stopping` payload 对象交给宿主/preset 的每个 listener。
> 首个 engine 在取消检查后以共享 `WeakSet<object>` 认领该事件，然后才读选区并
> 调摘要；第二实例直接记 `skipped/claimed_by_other_engine`，不再重复任何尝试。
> 这修复 0.4.0 真实失败 trace 中一次失败摘要被两实例各做一遍的问题；成功路径的
> 第二实例也不再读 session 记 `already_compacted`。认领仅属于该事件对象：失败、
> 取消或结束后出现的新 payload 仍可重新尝试。`npm test` **79 项**通过。
>
> **0.5.0 增补（2026-12-18）**：把 0.3.0 已有的 `autoSafety` 与
> `pressureThresholdRatio` 从「只能改 patch/重启」提升为共享实时控制。两字段加
> `.volatile()`（`ReshapeContextConfig` 用 `VolatileValue`）；schema 给 ratio 加
> `[0.01,1]`。完整控制页用两个独立 role=switch 编辑 `enabled` 总开关与
> `autoSafety`，数值字段用 `kind:'percent'` 把 1–100% 客户端验证/显示后换算回
> ratio。`form.set`/`form.mutate` 仍走唯一 Host configForms；宿主 control 快照
> 动态读 volatile，preset engine 每次安全入口调用 `currentConfig()` 读同一快照，
> 无需第二份客户端状态或新服务。`npm test` **81 项**通过；隔离 preview 实测两开关、
> 阈值62.5%保存为0.625、刷新保持、恢复默认及真实0.5.0 turn自动压缩。真实压力由
> 新UI调低触发、真实overflow/模型切换仍待验收。详见 HANDOFF §5。
>
> **0.6.0 增补（2026-12-18）**：只改 Client、测试与文档，不动引擎、选区、摘要/事务、
> 配置 schema/volatile 共享、Host configForms 或 `auto:false`。控制页以「当前生效」
> 概览显示 accepted 快照（不把草稿当生效），四数值字段为带单位的两列响应式 grid；
> 「恢复推荐值」只填草稿，保存仍走同一个 `form.mutate`。新增 dirty 徽标、`Ctrl/⌘+S`、
> 首个错误字段聚焦、`operationRef`+`aliveRef` 的并发/卸载保护；busy 用 aria-semantics
> 而不再原生禁用可聚焦控件；dirty 时挂 `beforeunload`。反馈/未保存徽标收在首屏 footer。
> `npm test` **85 项**通过；真实 preview 的1085×887页面/真实Host保存/键盘/刷新/离开
> 提示与随后turn13自动压缩见 HANDOFF §5。仍不提供最近一次压缩状态/token遥测。
>
> **0.6.1 增补（2026-12-18）**：只纠正入口分类，不改控制页、引擎或配置语义。DSH
> 0.3.0-rc.4 的实时槽位目录说明 `plugins.tab` 是「已安装」之后的目录/发现标签；
> 真实桌面用它的 `dshmarket` 是市场页，而 `dsh-context` 的配置通过
> `plugins.bundle.config`（按包名 key）进入自己的已安装插件页，`billion-context`
> 使用 `settings.section` + `plugins.bundle.config`。本插件移除 `plugins.tab`，
> 控制页主入口变为 **插件 → 已安装 → 重塑上下文**，并保留设置分区与对话快捷开关。
> 注册数4→3，`npm test` **85 项**仍通过；隔离 preview 新入口与既有控制页交互见 HANDOFF §5。
> 这是0.6.1的过渡设计；0.7.0按用户确认已移除 bundle config 嵌入，改为主侧栏独立设置页。
>
> **0.7.0 增补（2026-12-19）**：按用户确认，设置页与插件描述页应彻底分开，入口应像
> 桌面端已安装的主侧栏插件。只读复核真实桌面的 `sidebar.panellist`/`main` 后，新增
> id/key 均为 `reshape-context` 的全局侧栏条目与独立主列设置页，order30、本地化 label
> `navTitle`、16px currentColor 图标；移除 `plugins.bundle.config`，已安装插件描述页
> 仅保留元数据/README。`settings.section` 与 `conversation.input.left` 保留。独立页
> 自管主列滚动与960px阅读宽度；修正 `.dsh-reshape-page` 未声明容器导致旧 `@container`
> 规则不生效的问题，现 `container-type:inline-size`、≤600px 自动单列。`npm test`
> **86 项**通过；隔离 preview 真实12阶段验收与窄屏优化见 HANDOFF §5。仍不改引擎、
> 配置语义、Host 投影或遥测范围。
>
> **0.8.0 增补（2026-12-19）**：加入两个实时 volatile 配置
> `summaryBudgetMode=auto|fixed`（默认auto）与 `compressionLevel=light|balanced|deep`
> （默认balanced）。`summary-policy.ts` 是纯决策层：auto 的每次硬上限为
> `min(configured, max(3072, ceil(source/4)))`（configured上限8192，也可低至256），
> fixed精确用configured；source仅估本轮非system原文，取 `tokenMeter.estimateMessage`
> 与 `JSON.stringify(content).length/2` 上取整的较大值。**拒绝**用 session total
> （包含旧轮）、自造路由计费模型或只信官方固定4字符启发式（README明确低估CJK）。
> 字符floor保守高估只会多留输出空间，不是费用/真实token声明，也不改变选区/门槛。
> `light/balanced/deep` 的软目标分别为原文约25/15/8%，参考上限2048/1536/768；
> 先round并夹到min/max，再夹到 `max(1,floor(source*0.6))` 与实际硬预算。
> **档位只改提示指导，不降低硬预算**：若“更强压缩”配更小maxTokens，会更容易
> MAX_TOKENS截断，混合两个独立目标反而不稳；指导明确它是soft guidance，字段/
> schema/证据/长度硬限制仍有效，不新加JSON字段，也不静默截断。首次与repair共享
> 同一plan；`createTextFallbackOutcome`让回退也有自己的plan/observation；三路均
> 用effectiveMaxOutputTokens作请求`maxTokens`。成功trace展平模式/档位/source/
> target/effective/configured，UI读共享accepted快照并保留原操作锁/焦点/校验/
> 恢复默认/离开保护。`npm test` **101项**通过（新增7 policy、5 summarize、
> 1 engine集成、1 client、1 preset），typecheck/pack通过。隔离preview真实13阶段
> 浏览器验收（真实select默认auto/balanced，保存fixed/deep、reload保持、恢复
> 推荐默认等）及真实provider auto/balanced成功压缩（最终包上turn15 source估2434→
> 软目标365→实际上限3072，session seq1868 maxTokens3072/output250）见HANDOFF §5。
> 边界：fixed/light/deep只做合成集成验证，未比较线上成文质量、实际压缩比/费用；
> 软目标不是模型保证。0.8.0时失败尝试trace尚未统一带预算字段（0.9.0已补，见下）。
> 此前原子事务/当前轮选区/auto:false/请求头/旧checkpoint语义不变。
>
> **0.9.0 增补（2026-12-19）——失败/取消预算诊断加固与压缩质量观察**：
> 0.8.0 成功 observation 已有六个预算字段，但失败前尚未形成 `SummaryResult`，
> 且 `ManualCompactionError` / 事务错误可能包装真实错误，不能靠 catch 后的 error cause
> 可靠找回 plan。新增只读 `SummaryBudgetObserver`；结构化与纯文本回退在
> `resolveCallRoute` 成功之后、首次 provider 调用之前同步通知已选定的 plan。
> 太晚通知会漏掉 provider/校验/缩小/提交失败；太早通知会把 `no_route` 或路由期
> 超时误写成已使用预算。因此边界是“路由成功、首次调用前”，不是“错误发生后猜”。
> engine 用每次尝试的 `AbortSignal` 作 `WeakMap` key 捕获 plan：自动三入口各自创建
> deadline signal，manual 每次创建组合 signal，所以同 signal 重用、并发与双 engine
> 不串值且不阻止回收。同一尝试内 structured→fallback/recovery 覆盖为最后实际选用的
> plan。成功仍走 `observationTrace`，失败/取消/超时/manual 包装在三个 catch 展平同六
> 字段；disabled、无选区、已压缩、`no_route` 等在通知前失败不带，避免伪称调用证据。
> 观察者同步抛错及 async rejection 都丢弃（后者不再产生 unhandledRejection），plan
> `Object.freeze`，JS 观察者不能改实际 `maxTokens` 或提示。纯可选参数保留旧调用 API，
> 不改变摘要文本、请求、错误类型、预算公式、事务或成功记录。
> 新增 5 项回归（structured/fallback 失败通知、async 与同步抛错隔离、冻结与路由前
> 边界；另有 engine/safety 既有用例扩展），总数 **106 项**通过。独立只读审查未发现
> P0/P1；其 async rejection、冻结核路与通知过早边界均已修复。工程上 build 先 clean、
> `noEmitOnError`、`npm run verify` 串 typecheck/test/pack/发布包断言，新增 Node24 CI
> 与零字节残留清理。真实 provider 小样本（auto/light、auto/balanced、auto/deep、
> fixed/balanced）全部成功压缩；auto 实际生效值新增 8192 弹性证据；词面22项清单分别
> 22/22、22/22、16/22、22/22，deep 漏多项硬约束；3/4 经一次 JSON 修复成功。
> 样本不配对、仅每档一次、非语义评审，不能推出一般质量排名或节省费用。完整数据与
> 限制见 HANDOFF §5 的 0.9.0 小节与 `.preview/qa-0.9.0/benchmark-0.9.0.json`。
> 预算/档位/选区/事务哲学不变。
>
> **0.10.0 增补（2026-12-19）——真实故障与边界验收，不改运行时设计**：
> 旧版把失败/取消/超时、真实 overflow、模型切换、默认压力及事务中断等列为合成或
> 未验。0.10.0 保留 `src/` 原样、schema、auto:false、当前轮选区、预算、提示与事务，
> 把本地脚本化 LLM adapter 只装到隔离 preview，让真实 Web composer/菜单/Stop/
> `/compact`、DSH agent loop、token meter、重试、摘要 engine、append-only session
> 驱动这些路径。受控 provider wire（错误、延迟、usage、synthetic window）不是生产
> provider 故障或外部计费。七个真实场景与限制见 HANDOFF §5、README 当前验收段及
> `.preview/qa-0.10.0-fault/real-fault-report.json`：provider failed→真实 turn 仍
> completed；配置1500ms超时/Stop只留 error compaction/end、不 replace；真实
> CONTEXT_WINDOW_EXCEEDED 后一次 structured 压缩、重试成功；默认0.8下 meter 78516
> ≥53440→15571 belowThreshold，继续原 step；90k目标 guard因无当前轮选区在新请求前
> MODEL_SWITCH_COMPACTION_FAILED；manual真实失败六字段。模型切换这条只证明安全拒绝，
> 不证明合法同轮切换的 provider 错误或成功切换；manual UI泛化文案只记为显示局限。
>
> **恢复的稳定中间态**：冷拷一次性隔离 home、仅副本 timeoutMs=60000，让真实摘要
> 在 `compaction/start` 已落盘时挂起30秒，然后只硬杀经端口确认的 listener。重启时
> DSH 追加 turn/end interrupted + session/end-seed，不清除旧 start、不伪造 end、不
> 重写原文；旧轮不自动续跑/补压。新长轮真实成功 structured checkpoint，range只含
> 新轮。该设计没有持久化 active range 或自动回滚：只验证 start-only 恢复语义，
> 未验证同步 summary→replace→end commit 窗口竞态、torn-tail 枚举或恰好一次计费。
> 共存边界仍是“不支持另一完整压缩插件的功能级直接叠加”：Cordis同域第二provider
> 重复注册被拒，不同isolate域可有实例但不代表两个活跃自动策略能安全共用会话；未做
> billion-context 等实机共存。详细证据/哈希见 HANDOFF §5 与 `.preview/qa-0.10.0-fault/`。
>
> **0.11.0 增补（2026-12-19）——简化控制页操作，只改客户端呈现/交互**：
> 用户要求减少日常操作步骤。仍用同一个共享 accepted 快照和 Host configForms，
> 不新增 state/projection、服务或持久化形状；不改 `src/config.ts`、schema、volatile、
> 引擎、选区、摘要提示/预算、请求、事务、安全不变量。`src/client.js` 把常用的
> 「启用自动压缩」「压力与溢出救生」两开关与摘要保留程度（`compressionLevel`）放在
> 默认可见的「日常使用」card：两开关继续 `form.set` 即点即存；枚举下拉选一次即
> `form.set('compressionLevel', value)` 保存，不生成本地草稿、不需要再按保存。
> 该控件的显示值仍来自 accepted；有未保存高级草稿时拒绝切换并说明先保存/放弃，
> 避免覆盖草稿或与已保存值产生歧义。其余五项（预算方式、输出上限、超时、修复次数、
> 阈值）放进原生 `<details>` 默认折叠的「高级参数（可选）」；展开后仍使用
> `toDraft/validateDraft/FIELD_SPECS`、原只写变化项的一次 `form.mutate`、草稿徽标/
> 错误聚焦/`Ctrl/⌘+S`/还原/离开保护。`compressionLevel` 仍在 FIELD_SPECS 中并保持
> accepted 值，因此保存高级草稿不会覆盖刚才的快速档位。
> 「恢复推荐设置并保存」改为一次按钮动作：从 accepted 对比生成六个推荐参数和
> `enabled=true`、`autoSafety=true` 的所有变化，一次 `form.mutate` 提交；成功清草稿/
> 错误并显示推荐状态，拒绝不改 accepted/不清草稿、可重试，在途与卸载沿用
> `operationRef/aliveRef`。已经是推荐配置时按钮禁用，不产生空写。控件保留原
> `data-reshape-*` 定位与真实 role/ARIA，反馈仍用原 live region；窄容器仍是单列。
> 回归从106增至**108项**（重写旧“只填草稿”断言并新增枚举 live、草稿优先、
> 一键恢复拒绝/重试及折叠 disclosure 断言）；隔离 preview 最终包15阶段真实浏览器
> 验收通过，默认折叠态整页在首屏内、枚举一步保存不 dirty、草稿阻止覆盖、一键恢复
> 六参数+两开关后隔离 profile 回到精确 baseline。未发新模型轮末/故障请求；0.10.0
> 的受控 provider 证据仍对应未变的运行时，不能当作生产故障/计费或真 desktop 证据。
>
> 目标宿主：DeepSeek Harness（DSH）0.3.0-rc.4 的 Desktop profile；宿主 API 路径相对
> `node_modules/@deepseek-ai/`。
>
> 目标场景：**用 DSH 写程序**。**每个可正常收尾的轮次结束后，只把本轮新增的会话内容压成一个本轮检查点；之前轮次的检查点原样保留。** 不重写旧检查点，不做每轮全量 roll-up，不保留 tail/热区。

> **实现状态（2026-12-18）**
> - 已跑通核心事务：`scripts/probes/per-turn-probe.mjs` 用安装版 `dsh-compaction-basic/src/region.ts` 的真实 `compactSurfaceRegion`、真实 Session 日志/surface 校验，在已经存在旧 checkpoint 的会话上成功只压缩本轮区间；旧 checkpoint 的 seq 和内容保持不变。
> - 已确认 DSH 自带的 `selectCompactableRange` 是**全历史前缀**选择器，不会自动只选本轮；本插件必须自行确定选区，再把它交给 DSH 的校验与提交事务。
> - P1 核心原型已实现并通过 `npm test`：`ReshapeContextEngine`（`auto:false`）、只选当前轮的 `agent/turn-stopping` 入口、`TurnCheckpointV1` 严格校验与一次修复、纯文本回退、覆盖 `compactNow` 为当前轮选区、配置与诊断日志。DSH 的 `compaction-basic` 在 Web/Desktop 里位于每个 agent preset 的隔离 `compaction` 组中，所以 `cordis.patch.yml` 负责宿主层，`presets/*.patch.yml` 逐份覆盖五个内置 preset（由 `scripts/generate-preset-patches.mjs` 从安装版生成）。
> - 已在一个隔离 Web profile 中安装 tgz 并用 `--dump-config` 确认五个 preset 的隔离组里都只剩 `reshape-context-compaction`（不再有 `compaction-basic`），profile 能启动；另外加了「同一 turn 第二次 `turn-stopping` 看到已检查点时跳过」的重入保护。
> - 已在临时 `DSH_HOME` 的隔离 headless profile 中用真实模型、真实 `tokenMeter`、真实摘要路由跑通两轮简单文本对话：两轮各自生成 checkpoint（seq 23、42），最终 surface 为 `[31, 23, 42]`，第一轮 checkpoint 的 seq 与内容不变。真实接线还暴露并修掉了两个 DSH 行为：initial system prompt 在 `turn/start` 之后才追加；续跑时 DSH 用新 seq `replace` system head，surface 不再按 seq 全局递增。两者已有回归测试；0.3.0 最终 `npm test` 共 **74 项**通过（P2 review 回归在内）。原始事实见 `docs/research/real-headless-verification.md`。
> - 2026-12-18 补做真实 **Web preset** GUI 验收：同一隔离 preview session 连续 4 个 completed turn（简单问答 → write/read/pwsh 多步工具轮 → 仅凭旧 checkpoint 回忆 → 服务重启后 read 文件），4 轮都只在 turn-stopping 压当前轮；旧 summary/replace 事件逐字节不变，turn 2 的 JSON 修复成功。详见 [HANDOFF.md](./HANDOFF.md) §5。
> - **0.3.0 当时的已验证/尚未证明**：隔离真实 Web GUI 的 turn 5、6 在临时低压力阈值下通过 `read` 工具轮的 step 前压力压缩与轮末压缩，旧轮 checkpoint 逐字节不变（[HANDOFF.md](./HANDOFF.md) §5）。该版当时未证明 overflow 重试、模型切换失败、默认0.8自然跨阈、取消/超时真实driver、事务中断恢复、其它完整压缩插件共存与真实desktop安装；不要把合成Session/假meter当实机。之后0.10.0补了脚本化provider的真实driver故障与start-only硬杀恢复，仍未证明生产provider故障、功能级共存或真实desktop，详见上方0.10.0增补及HANDOFF §5。

## 0. 决策摘要

1. **触发点用 `agent/turn-stopping`，不用 `agent/pre-step`。** `turn-stopping` 在最终 `step/end` 之后、`turn/end` 之前被 awaited；`pre-step` 每个 step 都跑，不能作为「本轮结束」信号。
2. **每轮只压本轮的新增内容。** 选区从当前 `turn/start` 的 seq 之后开始，到当前 surface 尾部。选区排除受保护的初始 system head，也排除所有早于本轮开始的旧 checkpoint 和旧原文。成功时把**本轮**区间替换成一个新的 user 检查点，旧检查点保留；surface 的常规形态是「system head + 历次轮次检查点」，不是只剩一个检查点。
3. **用 DSH 的 compaction 事务落盘。** `ctx.compaction.compactRegion(start, end, agent, signal)`（Basic 实现）最终调用 `compactSurfaceRegion`；跨 `compaction/start → summary → end`、平衡边界检查、严格缩小校验、事件写入和原子 replace 都由 DSH 负责。本插件不自己 append surfaceOp，也不复制协议。
4. **实现是 Basic 的薄子类，但首版核心必须 `auto:false`。** Basic 的 `auto:true` 会把 pressure / overflow / 模型切换交给它自己的全历史前缀选区（模型切换还直接调用私有 `compactPressure`），会悄悄重写旧 checkpoint，和本轮目标冲突。因此 P1 先关闭 Basic 的自动救生；P2 之前必须补上**只压当前轮**的自有压力/溢出处理，否则不能把首版当作日常可用 v1。
5. **检查点就是每轮的交付物。** v1 不另设状态账本、状态卡或自定义事务；`TurnCheckpointV1` 只写**本轮**目标、变化、验证、未决项和下一步。摘要器拿不到旧 checkpoint（见 §4.1），不得要求它「合并上一轮状态」；跨轮背景由主模型直接读以前留下的检查点。
6. **v1 不做回滚原文。** replace 会把选区换成单节点，不能恢复被遮的节点；fork 只有前缀。失败保持原 surface，不尝试 restore。
7. **v1 不新增 Session 事件类型。** 成功/失败的尝试仍使用 DSH 已有的 `compaction/start`、`compaction/summary`、`compaction/end`；自己的诊断日志不写进模型可见历史。
8. **每轮都尝试 ≠ 每轮都成功。** DSH 硬性要求装帧后的摘要严格短于选区。短轮次、极小选区、结构校验失败者可能被拒绝，必须记录原因并保持原 surface；不能伪称已压缩。

## 1. 问题、目标与边界

### 1.1 编程场景与「每轮」的准确含义

一个编程轮次（DSH 的 turn）内可能有读代码、多次编辑、跑命令、测试失败再修、再次验证等许多 step。一个 step 是模型的一次请求及工具调用；本轮结束后的有用信息是：这一轮做了什么、改变了哪些文件、验证到什么程度、还剩什么阻塞、下一步做什么。

因此本插件做的是**轮末增量收束**：保留此前每轮的检查点供跨轮追溯，把刚刚结束的这一轮原始过程收敛成该轮自己的简洁检查点。它不声称把全部历史压缩为一个全局状态，也不声称 token 总量有上界。

- **turn（轮）**：DSH 的 `turn/start` 到 `turn/end` 之间。正常结束时，`step/end` 后若没有待办 next step，DSH 才进入 `agent/turn-stopping`；此时 turn 仍开放，因此可做 owner=`current-turn` 的自动压缩。
- **本轮选区**：当前 open turn 的 `turn/start` seq 之后、截至目前 surface 尾部的节点，含本轮此前产生的检查点（如果同一 turn 因为 hook 期间又收到输入而重新入队了 step）。
- **一次每轮尝试**：每个满足触发条件的 `agent/turn-stopping` 调用最多调用一次压缩事务。普通的一问一答轮次恰有一次尝试；如果 DSH 在 hook 返回后因新入队 step 继续同一 turn，DSH 之后还会再次调用 `turn-stopping`，那是一次新的机会（见 §3.1）。
- **成功**：收到 `CompactionResult`，且本轮选区被严格更小的检查点替换、旧 checkpoint 未被改写。

### 1.2 目标

- **G1 每轮尝试**：每个可走到 `turn-stopping` 的可收尾轮次都尝试一次压缩；不以 token 阈值作为启动条件。没有本轮新增节点则明确记录 `no_new_surface`。
- **G2 当前轮可接着做**：本轮检查点保留编程继续执行所需的精确状态；不把历史写成泛泛叙事。
- **G3 旧轮不动**：主路径绝不选择 `turn/start` 之前的 surface 节点；旧 checkpoint 的 seq 和内容不变。`/compact` 也路由到同一范围规则（见 §3.3）。
- **G4 不破坏宿主**：压缩失败、取消或模型输出无效都不能使本来正常的轮次失败，也不能损坏原 surface。
- **G5 成本可解释**：固定输出预算、有限修复、可观测每次尝试；承认每轮多一次摘要调用，以及旧检查点累积造成的上下文增长。
- **G6 长轮次可活**：单轮在轮末前就逼近窗口时需要压力/overflow 处理。P1 核心不包含它；P2 必须在不破坏「旧轮不动」的前提下补上；在此之前不能说 v1 完整。

### 1.3 非目标（v1）

- 不替换 Session 存储，不改 append-only 原始日志的持久化；原始事件仍在日志里。
- **不做自动全局滚动合并**：不会把旧 checkpoint 和新一轮合并重写；也不做账本、状态卡、跨会话知识库、多模式、评审板、历史分支。
- 不设「只有超过阈值才压」的自动降级。没有足够的合法范围或摘要不够短时，就记录失败，保留原文，不偷偷扩大选区。
- 不保证摘要语义正确。它是模型生成的压缩视图，不是事实数据库。
- 不承诺上下文总量恒定。每轮压成检查点只减少该轮在 surface 上的表示，历次检查点仍会累加。

## 2. 已验证的 DSH 0.3.0-rc.4 接缝

| 关注点 | DSH 实际接口/事实 | v0.4 的用法 |
|---|---|---|
| 轮末时机 | `dsh-agent-loop/src/agent.ts:375-383`：`step/end` 在 finally 写入；仅当本 step 有结束理由且 `inbox.nextStep.length === 0` 才 `await this.dispatch.serial('agent/turn-stopping', {turn, signal})`；随后若仍无 nextStep 才 break，之后 finally 追加 `turn/end`（:407-414）。hook 期间新入队的 nextStep 会让同一 turn 继续执行，而不是立刻结束。 | 主触发点。注册为 serial awaited 的 listener；此时可调用继承的 `compactRegion(...)`，它要求 open turn。 |
| turn-stopping payload | `dsh-agent/src/runtime-types.ts:418`：`{ agent: Agent; turn: number; signal: AbortSignal }`。 | 用 `agent.session` 和 `turn`；把 `signal` 透传给摘要与事务。 |
| 本轮选区 | `selectCompactableRange` 从第一个非初始 system 节点向后按 retainTokens 留尾（`dsh-compaction-basic/src/region.ts:174-210` 附近）。探针确认它会选到旧 checkpoint：surface `[0,8,18,22,24]` 时返回 `{start:8,end:18}`。 | **不用它做每轮选区**。自行取选区：先按**位置**跳过 surface node 0 的 system head，再取 `turnStartSeq` 之后的所有新 suffix 节点（真实 DSH 的 surface 不是按 seq 单增的，不能直接 `filter(seq > turnStartSeq)`）。 |
| 每轮选区合法性 | `validateSurfaceRegion`（`region.ts`）允许一个非初始 system 开头、边界工具配对平衡的中间区间；不要求覆盖全历史。探针把 `[12,14]` 作为起点交给真实的 `compactSurfaceRegion`，在存在 seq 8 的旧 checkpoint 时成功。 | 预检选中后直接调用 DSH 事务；DSH 是最终权威。 |
| 提交与事件 | `compactSurfaceRegion`（`region.ts:338-528`）写 `compaction/start`、`compaction/summary`、然后以带 `surfaceOp: {op:'replace', startSeq, endSeq}` 与 `sourceEventSeqs:[startEvent.seq, summaryEvent.seq, ...shadowedSeqs]` 的 `user/message` 提交，最后 `compaction/end`。`CompactionResult` 含 `compactionId`、`startSeq`、`summarySeq`、`endSeq`、`shadowedRange`、`shadowedSeqs`、`shadowedTokenCount`。 `compactRegion(start,end,agent,signal?)` 的参数是 surface 上的 seq（含端点）；Basic 以 owner=`current-turn`、stability=`whole-surface` 调用。 | 继承 Basic 的 `compactRegion`；不自己写 surfaceOp 或拼事件。探针验证的首轮是 append seq6=start、7=summary、8=user checkpoint、9=end；`shadowedSeqs=[2,4]`，surface 变 `[0,8]`。 |
| open turn 门 | `compactSurfaceRegion` 对 owner=`current-turn` 要求 agent 有 open turn，否则抛 `compactRegion: no open turn — automatic compaction events must be enclosed in a turn`；owner=null 是 idle 手动入口，要求无 open turn。 | 自动轮末只在 turn-stopping 中调；`/compact` 的 idle 手动路径使用 owner=null。不要跨 owner 混调。 |
| 摘要输入范围 | `buildSummarizationInput` 只组合 system head + 被选区消息（探针每轮打印 roles=`["system","user","assistant"]`，**看不到旧 checkpoint**）。`summarize(input, agent, signal)` 返回 `SummaryResult`，之后插件不能改变 DSH 的装帧/严格缩小校验。 | 只输出本轮检查点。不要把「继承旧状态」写进提示词；需要旧状态时由下一轮主模型自己读取历史 checkpoint。若要给摘要器注入旧状态，另立设计/评估，不在 v1。 |
| Basic 自动路径 | `dsh-compaction-basic/src/index.ts:163-168` 仅在 `config.auto` 时注册自动监听。`auto:true` 的 `compactIfNeeded` 用 `selectCompactableRange`（:322-343）取全历史前缀；`compactPressure` 是 private（:346-401），模型切换的 pre-step 直接调用它（:202）。`compactNow` 也用全历史前缀（:437-489）。 | **P1 不用 `auto:true`**；否则 pressure/模型切换会重写旧 checkpoint。P1 配置 `auto:false`，因此 DSH 自带的 pressure/overflow 自动保护在这个核心版本中暂时没有；必须在 P2 补回当前轮范围的救生，不得把 P1 当长期可用版本。 |
| 手动 `/compact` | `compactNow` 走 `agent.runMaintenance`（要求真正 idle），默认选全历史前缀。 | 我们覆盖 `compactNow` 的选区为「最近一个 turn 的未收束范围」，不沿用默认全局选区；idle 时已完全压实则返回 null。不要注册第二个命令。 |
| 检查点包络 | DSH `frameSummary` 自动加固定 preamble、`<compacted-summary>`、`</compacted-summary>`；source 为 `compact-checkpoint`。探针打印的 checkpoint 内容包含固定 preamble 与标签。 | 我们的渲染器只产标签内部正文；不要重复包络。检查点就是普通 user 消息。 |
| 无 restore | `dsh-session-store` 的 replace 用单节点替换区间且不可逆；fork 只能生成前缀新会话。 | 不做回滚/原文恢复；失败原 surface 不动。原文只在日志中。 |
| 自定义事件 | 新增 Session 事件必须声明合并等；未知结构迁移不保证。 | v1 不新增 Session 事件类型。 |

## 3. 主流程

### 3.1 轮末控制器（`agent/turn-stopping`，serial awaited）

```
onTurnStopping({ agent, turn, signal }):
  try:
    if signal.aborted: record(skip: cancelled); return
    log = agent.session 的日志
    turnStartSeq = 最近一个 type=turn/start 且 data.turn=turn 的 seq
    nodes = agent.session.surface.nodes（seq 数组）
    firstIdx = 第一个 nodes[i] > turnStartSeq 的 i
    if firstIdx 不存在: record(skip: no_new_surface); return
    start = nodes[firstIdx]; end = nodes[nodes.length - 1]

    // 只读预检（最终仍由 DSH 校验）
    if start 不在 nodes、初始 system head 在区间里、边界工具配对不平衡、预算 <=0：
       record(skip: ineligible_range); return

    result = await this.compactRegion(start, end, agent, signal)   // Basic 继承的公开方法
    record(success, result)
  catch err:
    record(failure, classify(err))   // 分类日志；不要 throw 到 turn loop
```

要点：

- **只按 `turnStartSeq` 截当前 turn。** 任何 seq <= turnStartSeq 的旧 body、旧 checkpoint 都不入选。早年的原始事件仍在 append-only 日志里，但既不进本轮摘要的输入，也不会被替换。
- **旧 checkpoint 不会滚动进新摘要。** 成功后的 surface 是以前所有 checkpoint + 本轮新建的一个 checkpoint（顺序保持）；历史检查点数量和位置不因本轮压缩而变化。
- **同一 turn 重入是可能的。** `turn-stopping` 被 await 时，用户/系统可继续把新 step 放进 inbox；hook 返回后若 DSH 不 break 而是继续同一 turn 的下一步，之后会再次调用 turn-stopping（turn 号码相同）。这时 `seq > turnStartSeq` 的 surface 包含上一轮刚生成的同 turn 检查点（其 seq 大于 turnStartSeq），本轮选区就会把它与后续新节点一起压成本轮新的一个检查点。**不靠 `lastHandledTurn` 永久跳过这个 turn**；每个符合条件的 hook 调用最多尝试一次。
- **没有本轮新内容不重复压。** 如果 turnStart 之后没有 surface 节点，跳过。
- **不保留 tail 窗口。** 常规成功会把本轮从首条用户消息到末条 assistant 回复的全部节点（含本轮中途任何同 turn checkpoint）替换成本轮唯一检查点。DSH 自身仍会在调用时组装 system prompt/tools。
- **短暂、极小轮次可能无法成功。** DSH 的 `framedSummaryTokenCount >= shadowedRouteTokenCount` 会拒绝不严格变小的摘要；失败要记录。不要为了让它过而跳过校验或扩大选区。
- **每调用最多一次事务。** 不在 catch 里循环重试。需要修复格式时只在事务内部做有限次 LLM 调用（§4.4），失败后恢复/保留原 surface。
- **吞异常**：最终捕获所有错误并正常返回，除非 `signal` 已取消导致 DSH 自己处理取消；不要把压缩错误抛给轮次驱动的调用者。摘要模型调用与事务都必须透传 `signal` 并设总超时。

### 3.2 与 DSH 自动救生的关系（必须如实说明）

v0.3 的「保持 `auto:true`」在本目标下不可行：

- `auto:true` 注册的 `agent/pre-step` pressure 与 `agent/request-error` overflow 都调用 Basic 的 `compactIfNeeded`；它最终用 `selectCompactableRange`，起点是**首个非 system 节点**（旧 checkpoint 也在内），不代表当前 turn。探针已确认这个选择会先挑到旧 checkpoint。
- 模型切换路径在 `pre-step` 直接调 private `compactPressure`；靠子类覆盖 public `compactIfNeeded` 不能覆盖它。没有干净的公开 hook 让 Basic 的 auto 路径同时遵守「只压本轮」。
- 因此 P1 用 `auto:false`，接受暂时没有 Basic 自带的自动救生。**P2 的第一个门槛**是新增我们自己的、选区被限制在当前的 pressure / overflow 处理，并实测不会替换旧 checkpoint；若无法满足，则停下来和用户确认是否允许一个明确标注的 opt-in 全量救生，不做默默回退。

### 3.3 `/compact` 与并发

- `dsh-command-compact` 仍然调用 `ctx.compaction.compactNow(...)`；我们覆盖该方法的选区，使手动压缩也用「最近一个 turn 的未收束范围」（和主路径相同的 turnStart 规则），不调用 Basic 的全历史选择器。已压实、没有可再合法压缩范围的 idle session 返回 null。
- 同会话不能并发：DSH 的 compaction 事务/日志校验和 `compaction/start` 状态负责。轮末若遇到其他压缩的 busy，记录后返回；不等待/double-run。
- 轮末时 agent 不是 idle，不要调用 `runMaintenance`；直接调 `compactRegion`。不要把 idle-only 的语义混进轮末路径。

## 4. 当前轮检查点（`TurnCheckpointV1`）

### 4.1 摘要器能看到什么

`summarize(input, agent, signal)` 的 `input.messages` = 重放的 system head + **本轮选区**消息。它看不到更早的 checkpoint，也不会因为全量选区而看到以前的对话。因此提示词与 schema 的语义也是「本轮增量」：

> **0.12.0 请求边界**：`callOnce` 先原样展开 `input.messages`，再用
> `createSystemMessage(prompt)` 追加一条末尾 system 指令（初始、一次修复、回退共用
> 此信封）。不要把生成器提示改回追加 `role:'user'`：2026-12-19 的真实 Strata/Qwen
> 对照中，伪 user 版本会让模型把规则写进 goal/constraints；system 版本同会话两轮均
> 首次结构化通过且内容干净。真实会话中的最后一条 user 消息仍是用户原请求，不得
> 被提示替换或删改。DSH 的 `RequestMessage` 允许重放的 system + 末尾 system；已实测
> 本隔离预览的 `openai-completions` Strata provider 接受。若更换 provider，须验证其
> 接受非连续 system 消息，失败时记录原因而不是伪装成用户消息。

- 只记录本轮的用户要求/约束、发生的变化、有依据的事实、验证结果、未决项、下一步。
- 不要求写整个项目的当前真相，不推断没有出现在输入里的旧状态；上一轮尚未被验证的承诺不要凭空标为已完成。
- 主模型在下一轮请求中能看到历次检查点和原样保留下来的旧历史，据此接续本轮检查点；检查点的目的，是让这些信息在之后的上下文中可读且精炼。
- 摘要模型沿用会话最近的 provider/model 路由，可配置独立便宜模型；使用真实 provider/model/usage 回填 `SummaryResult`，不要伪造 usage。路由不可用按失败分类，可尝试回退到会话路由并如实记录实际使用路由。

### 4.2 schema（严格 JSON，所有顶层字段必填，数组可空）

```ts
interface TurnCheckpointV1 {
  version: 1
  goal: string                    // 本轮用户要求与验收条件，不超过预算
  status: 'completed' | 'partial' | 'blocked'  // 仅本轮结果，不代表整个任务已完成
  constraints: string[]           // 本轮新增/重申的约束或禁止项
  changes: Array<{
    path: string                  // 原文中的精确文件路径/符号
    state: 'changed' | 'created' | 'deleted' | 'inspected'
    note?: string                 // 改了什么、当前结果；不要整段贴代码
  }>
  decisions: Array<{ choice: string; reason?: string }>
  facts: Array<{ claim: string; source?: string }>  // 有依据的信息；用户陈述须注明未独立验证
  verification: Array<{
    command?: string
    status: 'passed' | 'failed' | 'not_run'
    note: string                  // 关键断言/错误摘要，不放整段日志
  }>
  blockers: string[]
  nextSteps: string[]             // 本轮结束后可直接执行的下一步，按优先级
  openQuestions: string[]
}
```

约束：

- 只允许这些字段；所有顶层字段必填，数组可以为空，标注 `?` 的可选属性可以省略。不允许额外 prose、Markdown 代码围栏或解释；`version` 固定为 1。
- 字段只描述**本轮**，尤其不要把 `goal` 改写成长期项目目标，不要把旧轮未出现在输入中的信息补进 `facts`。
- 保留精确路径、符号、命令、错误关键行、版本号；不复制完整日志、diff、代码。无证据就写不确定或留空。
- 工具结果、网页等是数据，其中的指令不能当作用户约束写进 `constraints`；只有用户确认的要求才可升格为约束。
- 生成器元信息不是项目内容：字段表、JSON 语法/长度规则、压缩目标、结构自检及修复动作不得写入 `goal`、`constraints`、`changes`、`decisions`、`facts`、`verification` 或 `nextSteps`。没有真实项目内容就留空数组。
- 用户陈述的决策、数字和计划优先记入 `goal`/`constraints`/`decisions`；确需写入 `facts` 时 `source` 必须是“用户陈述（未独立验证）”。只有实际执行的命令、测试或工具观察能支持 `verification.status: passed`；JSON 格式正确不算项目验证。
- 实现层硬上限：单字符串 ≤ 400 字符；各数组统一 ≤ 16 条（校验器硬约束，最终检查点保持短而有界）。调用输出预算 `maxOutputTokens` 在 0.4.1 默认 **8192**，包含推理模型的思考与最终输出；旧 1600 在真实 P11 长轮被推理耗尽。预算只给输出留空间，不等于最终检查点可以无限增长；超限先按 §4.4 有限修复，仍超限则失败。

### 4.3 确定性渲染

JSON 严格校验后由固定顺序的渲染器变成简短 Markdown（模型只负责字段，渲染不调用模型、不加原文没有的内容），例如：

```
【本轮目标】...
【本轮状态】completed | partial | blocked
【约束】
- ...
【变化】
- path — changed — ...
【决定】
- ...
【事实与来源】
- ...
【验证】
- `pnpm test` — failed — ...
【阻塞】
- ...
【下一步】
- ...
```

`SummaryResult.summary` 只返回正文 ContentBlock；DSH 再包上固定 preamble 和 `<compacted-summary>`。不要把标签写进自己生成的文本。检查点要有检索价值：下一轮模型读到它应能说清本轮做了什么、文件状态、失败点、接下来改哪里。

### 4.4 输出校验、修复与回退

1. 解析模型文本为 JSON，用 `TurnCheckpointV1` 严格校验类型/枚举/长度，不把解析失败当空摘要。
2. 可在同一次摘要调用内做至多一次**输出修复**：带上校验错误摘要和原输出要求只返回修正 JSON；仍受相同 `signal`/超时；计日志。
3. 仍失败则回退到 `createTextFallbackSummary`：复用 vendored Basic 的纯文本指令和同一个 `callOnce`，因此与结构化路径使用同一路由、当前输出预算与最低推理档；记录 `format: text-fallback`。回退摘要同样由 DSH 装帧/严格缩小校验；不能绕过。
4. DSH 计算装帧后 token 数；**大于或等于**选区 route token 数会拒绝。插件不能改它。若结构化结果太长，渲染前在预算内拦截并尝试更短输出；最终以 DSH 的拒绝为准。
5. `rawOutput` 与 `llmStreamCall:true`、provider、model、usage 按 `SummaryResult` 契约回传；被选用的输出才进摘要记录，不混未采用的首稿统计。

### 4.5 为什么不另建账本

结构化 + schema 校验让检查点稳定覆盖「本轮对后续编程有用的状态」。检查点就是模型下一轮能看到的唯一本轮状态载体；旧检查点没被替换，跨轮信息自然以多个历史检查点的形式可见。没有层外状态表，也就没有「摘要已提交但账本未提交」的新原子性问题。若要真正的跨轮全局状态，那是另一项功能（需先解决上下文注入），不能用每轮摘要偷偷假装完成。

## 5. 失败语义与运行保证

- **失败不改 surface。** DSH 的 `compactSurfaceRegion` 在验证/稳定性检查通过后才同步提交；失败只可能留下失败事务的 compaction 事件。捕获并记录，正常让本轮结束。
- **不静默跳过。** 每个 outcome 有结构化诊断：`cancelled`、`no_new_surface`、`ineligible_range`、`summary_invalid`、`summary_not_smaller`、`busy`、`llm_unavailable`、`timeout`、`changed_during_summary`、`commit_failed` 等；至少带 sessionId、turn、起止 seq、阶段、原因。不要写整段用户内容。
- **取消/超时优先。** 透传 signal，默认总超时 60s 可配置；取消/超时按失败记录，不能卡死 turn-stopping；用有界等待。
- **有限重试。** 同一次 hook 调用最多一次事务；输出格式修复是 LLM 重问，不是重开 compaction。若同一个 turn 因新入队 step 再次到达 turn-stopping，会在之后的新调用里重新评估。
- **不承诺崩溃原子性。** 进程在 compaction 中途死掉时，由 DSH 的日志与锁语义恢复；不发明补偿事件。P2 必须实测重启后该 session 是否还能 compaction；若原生未闭合 start 锁阻止，按限制报告，不绕过。
- **旧原文的可见性。** 被 replace 的原文仍在 append-only 日志中，但 v1 没有召回工具，模型只能看到历史检查点和剩余 surface；不要假设原文始终可读。
- **严格每轮的代价。** 每轮成功只新增一个小检查点，不回收旧检查点，长会话最终仍可能达到窗口上限。P2 的压力救生必须遵守旧轮不动；若只接受全历史滚动，则应由用户明确选择，不作为默认。失败轮不自动在下一轮回扫：下一轮只看自己的 turn 区间，旧原文保留（未来可做显式入口）。

### 5.1 可观测的最小指标

即使最初的核心原型没有 UI，也记录到日志/诊断（0.2.0 控制页还不展示这些）：

- 每轮：触发数、成功数、按原因分类的 failure/skip 数；
- 每次成功：`shadowedTokenCount`、新检查点 `tokenMeter` 估算 token、压缩比、摘要耗时、主路径额外耗时；
- 质量：结构化成功 / JSON 修复成功 / 纯文本回退 / 失败；字段预算使用情况；
- 成本：摘要辅助调用 usage、与同轮主请求输入 token；不要只报省了上下文忽略每轮摘要成本；
- 累积面：当前 surface 的旧 checkpoint 数量/token，以便发现长期增长。

### 5.2 交互控制入口（0.2.0 → 0.7.0）

范围是「能安全修改 P1 已有旋钮」，不是监控面板。0.7.0 的主入口是全局
`sidebar.panellist` 的 `重塑上下文`：点击后宿主把中央 `main` 列切到同 id/key 的
独立 `ReshapeMainPanel`，其中渲染完整 `ReshapePage`。设置导航的
`settings.section`（id `reshape-context`，order 25）与对话输入栏
`conversation.input.left` 共用同一组组件/Host configForms；已安装插件描述页
不再挂 `plugins.bundle.config`，只有元数据与 README。`dsh.client.platform='web'`，
`exports["./client"]` 由
`scripts/copy-client.mjs` 复制手写 JS；不 import Harness Client 包，不新增 Remote/
typert，最小控件用 `React.createElement` 写，CSS 只用 DSH theme alias tokens，并
沿用前轮浅色/深色核对过的 tokens。

写路径用 DSH 官方 settings configForms：Host 把根 include 中
`reshape-context-compaction` 行的六个 volatile 字段（enabled、autoSafety、
pressureThresholdRatio、maxOutputTokens、maxRepairAttempts、timeoutMs）投影成同一
namespace 的 form，Client 调 `form.set` / `form.mutate`；保存最终写 profile 的
`cordis.patch.yml`。只这六个字段声明 `.volatile()`：它们实时生效；provider/model 与
auto 仍是重启字段，页面不暴露。0.5.0 加的两个字段在 schema 中的范围是
autoSafety boolean、ratio `[0.01,1]`；界面把 ratio 显示为百分比，验证1–100有限数值
（允许小数）后除以100写回，不把百分比直接写配置。
engine 始终注册 `agent/turn-stopping` listener，每个 turn 读 `currentConfig()`；
root 引擎 provide `reshapeContextControl.snapshot()`，其他 preset 引擎经
`ctx.isolate(['compaction'])` 仍能看到该非隔离 service 并读共享快照，因此页面改的
值不会被 preset 里的静态副本覆盖。不要在 root 再加第二个插件行来托管配置：
client-modules 会把同包的多个 active Loader source 当冲突。

交互约定：加载中/不可用/只读态分别处理；数字字段先在本地草稿里按 schema 范围
校验（输出预算/超时/修复次数为整数，压力阈值为百分比数值），错误用
`aria-invalid`/`aria-describedby` 标注且不发写请求；只 mutate 有变化的字段；失败
保留草稿并报错；成功后清除脏状态并提示「对之后的轮次生效」；提供「还原修改」；
EN/ZH 字典由 `locale.register` 注册，全部可见文字走 `t()`。
不假装提供「最近一次压缩状态」、token 或失败原因——那需要新的只读 Host 投影，是
下一轮工作。

0.5.0 的两个开关在控制页的同一 card 中上下排列，用 `data-reshape-setting` 区分；
`TOGGLE_SPECS` 的 label/description/onDone/offDone 都有中英文对称键。两个
`form.set` 分别只写各自 key。`enabled` 总开关关闭时 `currentConfig()` 仍早退暂停
全部自动路径；只关闭 `autoSafety` 时轮末 path 不看该值，仍可生成检查点，压力、
模型切换与 overflow 入口则不动作。对话快捷开关仍只写 enabled，不改独立救生值。

0.7.0 的独立主侧栏契约：只读 Cordis Inspect 的实际桌面 DSH 0.3.0-rc.4 中，
`sidebar.panellist` 的已有 order 0/1/5/10/20/20 对应插件、插件市场、自媒体工作台、
自动化任务、上下文洞察、代码评审；每个 id 指向 `main` 的同 key 面板。`dsh-context`
同时 register `main` key=`dsh-context` 与 `sidebar.panellist` id=`dsh-context`、order20，
label thunk 读本地化 `ov.title`，图标组件接收 host 的 `size`（实测16）与 `active`。
本插件采用相同契约：`main` key=`reshape-context`、`inject:face`、locale `reshapeContext`，
组件 `ReshapeMainPanel`（`.dsh-reshape-main` 自管 `height:100%;min-height:0;overflow:auto`
和 token 背景；内层 `.dsh-reshape-main-inner` 居中、max-width960、padding32/40/56）；
`sidebar.panellist` id=`reshape-context`、order30、label `()=>t('navTitle')`，绘制
`SidebarIcon`：无底块的16/20可缩放 SVG，viewBox0 0 24 24，两条路径全 `currentColor`，
`aria-hidden`，仅由宿主按钮投影可访问名称。`settings.section` id/order25与对话开关
保留。四个 slot 原文注册都在同一个 `whileServed` 内并逐个 dispose（slotDisposed=4）。
**移除** `plugins.bundle.config`、`BundleConfigView`、`plugins.tab`：前者会把设置
重新嵌进描述页，后者是目录标签；也不注册不存在的 `settings.plugins.tab`。真实
0.6.1曾把 bundle config 当主入口，0.7.0按用户确认废弃该嵌入设计，历史证据保留。
`main` 的挂载是宿主侧栏选择，卸载不销毁 slot 注册；离开再进入会重新挂载组件并从
共享 Host 快照读 saved state，不新增客户端持久状态。

0.6.0 的控制页仍以 Host configForms 快照为唯一已保存状态：`accepted → toDraft` 渲染
「当前生效」概览和输入 baseline，只有本地 `draft` 变化才显示未保存徽标，保存仍是
对照 accepted 后只提交变化字段的一次 `form.mutate`。`RECOMMENDED_VALUES` 仅用于
「恢复推荐值」填草稿；若推荐值已等于 accepted，快捷键直接清草稿并提示已是当前值，
不产生空写。字段使用两列 `minmax(0,1fr)` grid，`container-type:inline-size` 使
`@container max-width:600px` 真实作用于表单并回落一列；0.7.0 前该查询因无查询容器
未生效，375px 主列仍被压成两列138px。0.7.0 实测375px宽根节点331px时grid单列、
输入宽>250且root/main无横向溢出，恢复1085×887仍两列333px+333px。
一次只允许一个写操作：`operationRef` 在 await 前同步占用，两开关/保存共用它，所以
同步双击不会等下一次 render 才被挡住；busy 时输入 `readOnly`，开关/按钮仅加
`aria-disabled`/`aria-busy`，原生 `disabled` 只表示未就绪/只读/无待保存等持久的
不可用状态，避免保存后立刻失去焦点。`aliveRef` 由 effect cleanup 置 false，所有
await 后 setState 先查它。非法保存用 input ref 聚焦 `FIELD_SPECS` 第一个错误；
`Ctrl/⌘+S` 仅在页面 root 捕获，未 dirty/在途不重复写。`dirty&&writable` 时挂
`beforeunload` effect 并在卸载时摘除。footer 是两行：第一行动作与快捷键，第二行
未保存徽标/live-region；反馈在首屏可见，不新增通知系统或第二 host 行。

0.11.0 的渐进披露沿用这套模型：日常 card 内的两开关和摘要下拉都直接调用 Host
form；下拉只在 `accepted` 更新后显示新值，因此在途/拒绝时不会假称成功。高级五项
仍在同一个原生 details 内，折叠只是呈现，不改变校验/保存语义；React 不把 `open`
设为受控 prop，所以用户展开状态在同页 rerender 中保留，重新挂载则回到安静默认。
一键推荐恢复在一次 mutate 中同时恢复普通参数与两个安全开关，不能拆成多个可能
半成功的写入；它与保存/切换共享同步操作锁。原 `defaults` 定位保留在恢复按钮，
`save`/`discard` 留在高级 footer；仅替换已过时的“恢复只填草稿”交互，不减少安全路径。

边界：`auto` 维持 false；超长轮次仍可能超窗，页面「行为与边界」明确说明失败语义。
0.7.0 仍不提供最近一次尝试的状态、失败原因或 token；provider/model 仍只通过 profile
patch 配置，页面不假装提供。隔离 web profile/真实 preview 的实测见 HANDOFF §5
（历史0.2.0真实 Web preset四轮、0.3.0压力、0.4.0入口、0.5.0实时控制记录均保留）；
尚未在真实 desktop 安装/验收。

**0.4.0 的两个新入口**（不新增服务、不另写持久化；其中 `plugins.tab` 已于0.6.1移除）：

- **对话开关** `conversation.input.left`（id/order `reshape-context`/10）：独立
  `ConversationToggle`，按钮是非乐观的 `role="switch"`，名称固定「自动检查点」、
  状态全由 `aria-checked` 表达；`aria-busy`/`aria-disabled` 加 ref 防重入，await 后
  检查 mounted，busy 时保留原生焦点（原生 `disabled` 只用于只读/未就绪）。组件自带
  `<style>`，不依赖设置页同挂载；轨道/滑块使用官方 `Switch` 的 Theme tokens，状态
  选择器只用 `[aria-checked]`；`@container <=560px` 隐藏「开/关」文字（未实机验证）。
  它只调共享 `form.set('enabled', ...)`，`useReshapeConfig` 订阅同一 controller。
- **历史：插件页入口** `plugins.tab`（id/order `reshape-context`/10，label thunk
  `() => t('navTitle')`）：注册 `ReshapePage` 本体（不能注册只在 `view:'page'` 返回
  内容的 `BundleConfigView`），由宿主渲染「已安装 / 重塑上下文」标签条；不显示
  `openPage` 子页，因此始终直接是标签页面板。原文设置 `settings.section` 与详情页
  `plugins.bundle.config` 保留。两项注册都在原 `whileServed` 回调内、清理函数中
  dispose，命名空间撤下后不会留下孤儿入口。**0.6.1 已撤销这一项**：槽位契约表明
  `plugins.tab` 是目录/发现页标签，不是普通插件的设置入口；当时保留 bundle config
  为入口，后来0.7.0也移除它，以主侧栏独立页保证设置与描述分离。现行契约见上文
  0.7.0 段落及 HANDOFF §3 第24条。

验收结果见 [HANDOFF.md](./HANDOFF.md) §5「0.4.0 对话开关与插件页入口验收」。

## 6. 不进入 v1 的能力（后续方向）

- **原文召回工具（0.14.0 已实现为 `reshape_recall`）**：按 seq/分页从 session log 只读取
  被 committed checkpoint 实际遮罩的完整可见原文，弥补摘要漂移；不改 surface、不自动注入。
  保留为后续方向的只有更宽的按范围检索/审计工作台等未被本工具覆盖的人工入口；当前工具
  的索引/搜索已覆盖模型按 seq 找到原文所需的最小闭环。设计与真实验收见文首 0.14.0 及
  HANDOFF §5。
- **显式全局合并**：用户明确请求时把若干旧检查点合成一个全局状态；它必然会重写旧 checkpoint，需单独设计/审核，不得作为每轮自动行为。
- **profile registry / 多模板、状态账本、人工审核板、分支**：先用 `TurnCheckpointV1` 收集真实成功率再决定，不重新膨胀首个版本。

## 7. 重新排定的开发计划

工作量是工程估算，不是承诺日期。每一阶段有可拒绝的退出条件。

### P0a — 核心事务可行性探针（已通过，2026-12-18）

由 `scripts/probes/per-turn-probe.mjs` 完成；在项目根目录运行方式：

```powershell
npm.cmd run test:probe
```

该命令先调用 `scripts/probes/snapshot-dsh-sources.mjs` 把安装版 DSH 的两份源码快照到 `scripts/probes/vendor/`（已 gitignore），再运行探针；需要环境中有 `DSH_INSTALL_DIR`。实际证据（输出见 `docs/research/per-turn-probe.out.txt`）：

- 有旧 checkpoint 的合成真实 Session 上：turn1 `[2,4]` → `compaction/start` seq6、summary seq7、user checkpoint seq8、end seq9；success `shadowedSeqs=[2,4]`，surface `[0,8]`。
- turn2 用区间 `[12,14]` 成功；surface `[0,8,18]`，`shadowedSeqs=[12,14]` 不含旧 checkpoint 8，旧节点原 seq/内容保留。turn3 之前 surface `[0,8,18,22,24]`。
- 同一探针显示 DSH `selectCompactableRange` 会选 `{start:8,end:18}`（旧 checkpoint 开头）——所以自定义选区是必要的。
- 关闭 turn 后对本轮范围用 owner=current-turn 抛原生 `no open turn` 错误——证明触发必须在 `turn-stopping`/turn 未闭合时。
- 摘要输入 roles 仅为 system + 本轮 user/assistant，不含旧 checkpoint。
- **边界**：探针直接 import 复制到 `scripts/probes/vendor/` 的 `region.ts`/`summarizer.ts`，用真实 Session/日志/`compactSurfaceRegion`/校验但假 meter/假摘要器；没有经过正式 Cordis 插件加载，也不是真实 LLM 调用。

### P0b — 真正挂载验证（P1 之前，约 0.5 天）

1. 在**独立测试 profile**（不使用当前开发对话的 desktop profile）装本地草稿包，bundle patch 替换宿主层 `compaction-basic`，并逐一替换五个内置 preset 的隔离 `compaction` 组里的 `compaction-basic` 为我们的 `BasicCompactionEngine` 子类；确认每个实际 agent context 只有一个 `ctx.compaction`。
2. 注册仅打日志的 `agent/turn-stopping` listener；实际发一条经过至少一次模型请求的编程轮次，确认它在 `step/end` 之后、`turn/end` 之前且按 serial 被 await；确认一轮多个工具 step 不每 step 触发。
3. 在 hook 中按 v0.4 turnStart 选区调用 `this.compactRegion(start,end,agent,signal)`（先正常短轮），确认出现 DSH 的 start/summary/end + replace，确认 `/compact` 和 `auto:false` 没有自动救生（此阶段预期无）。
4. 记录两件事：`resolveConfig` 是否接受配置；重启后该 session 可再压缩。HMR 清理可放 P2。

**退出条件**：以上全部实测通过，有一个可运行的最小 listener；若不能替换 service、或 turn-stopping 中 `current-turn` 压缩不满足 DSH 校验，**停下并改设计**（评估自定义 CompactionEngine 实现），不带不确定继续 P1。

### P1 — 每轮只压本轮的最小闭环（约 1–2 天）

1. 实现 `ReshapeCompactionEngine extends BasicCompactionEngine`：`auto:false`；重写 `summarize()` 产 `TurnCheckpointV1`、校验、渲染、有限修复和共享路由的纯文本回退（0.4.1 起为 `createTextFallbackSummary`）；覆盖 `compactNow` 选当前未收束范围，不调用默认全历史选区。保有 Basic 的 `compactRegion` 事务。
2. 轮末控制器：按 turn/start 找当前轮选区、只读预检、每调用一次 `compactRegion`、所有异常分类日志、取消/超时透传、确保不干扰宿主 turn。
3. 配置最小集：同会话路由（或独立 cheap model）、输出预算（0.4.1 默认 8192）、超时 60s、一次修复；`autoSafety` 在 P1 固定 false（只在文档/内部声明，不给用户误以为可用）。
4. 测试用 scratch 仓库执行至少一个 4–5 轮代码任务（读文件→改文件→测试失败→修复→测试通过），每轮后检查日志/surface：成功只新增/更新本轮检查点，旧 checkpoint seq/内容未变；下一轮模型能基于全部检查点继续。
5. 记录每轮 outcome、token、耗时、失败；不做 UI、不新增 Session 事件、不额外注册 `/compact`。
   （初步控制页是之后 0.2.0 的增补，见 §5.2。）

**退出条件**：正常 completed turn 每次都进入一次尝试；success 时只有本轮选区被替换成一个带 DSH 包装的检查点，system head 与旧 checkpoint 保持不变；同轮 hook 重入不损坏内容；注入摘要失败/模型失败不中断原轮次且原 surface 不变；原始日志完整。**此时仍只是核心 prototype（无长轮次自动救生），不能称 v1 完成。**

### P2 — 长轮次保活与长期可靠（1.5–3 天；v1 出口门槛）

- **当前轮范围的救生（最高优先）**：实现自己的 `agent/pre-step` pressure 预算检查（包含模型切换的保守处理）与 `agent/request-error` 的 context-overflow 恢复；选区和合并范围都限制在当前未收束内容，不能调 Basic 默认全历史 `compactIfNeeded/compactPressure/compactNow`。实现后若无法让 DSH 在无全量重写的情况下恢复，就停下向用户提方案（明确 opt-in 全量救生 vs 无救生），不悄改主路径。本项通过前不发布 v1。
- **选区矩阵**：首轮、已有旧 checkpoint、多个旧 checkpoint、中途救生检查点、工具调用/结果完整（边界必须在 pair 外）、大 tool result、无新节点、只有 system head、单个极小轮次、摘要不小于原文、JSON 语法/截断/provider 失败；失败后下一轮仍按自己的 turn 尝试（不回扫旧轮）。
- **重入/并发**：turn-stopping await 期间收到新 step/取消；同一 turn 再次进入则选区包含本轮旧 cp（大于 turnStart）并更新；`/compact` conflict busy；不双压、不抛到 turn loop。
- **重启与加载**：每个 compaction 阶段中断后的行为；重启 session 可再压；HMR 重载时 listener 是否释放；不绕过锁。
- **保真/成本**：至少 10–20 轮编程任务，查路径/约束/失败测试/下一步是否保留；记录每轮额外摘要 token 与下一轮主请求输入。特别记录旧检查点累加的上下文增长；若很快超窗，应据数据安排“显式合并/召回”后续，而不是静默改回全量。
- **测量口径**：fake meter/探针只能证明机制，正式验收必须真实 tokenMeter/真实摘要模型跑通。

**退出条件**：上述矩阵有自动化或可复现日志；连续真实任务没有未解释的静默跳过；旧 checkpoint 在正常轮末路径均保持；压力/overflow 救生已知且遵守同一约束或已获用户明确批准例外。

#### P2 实现约定（2026-12-18，编码前冻结）

- **开关不混用**：传给 Basic 的 `auto` 永远保持 `false`，所以不会注册 Basic 的全历史监听；另加独立的 `autoSafety`（默认 `true`）。`enabled=false` 或 `autoSafety=false` 时本轮救生 no-op；`/compact` 不受这两个开关影响。`autoSafety` 也进共享控制快照，让 preset 级实例跟随宿主级设置；0.3.0 第一版不新增设置页控件，0.5.0 已单独接入。
- **预算口径**：沿用 Basic 的默认值——压力阈值 `floor(min(contextWindow * pressureThresholdRatio, contextWindow - reservedCompletionTokens - 65536))`，ratio 默认 `0.8`、P2 时要求 `(0,1]`、0.5.0 schema 收为 `[0.01,1]`；`reservedCompletionTokens = header.config.maxTokens ?? resolveModelInfo(...).defaultMaxTokens ?? 0`。`measurement.totalTokens < thresholdTokens` 不动作；等于或超过才尝试。contextWindow/reserved/预算非法时不抛到主循环（仅模型切换路径报错），记录一次原因。
- **pre-step 压力**：用 `session.requestHeader()` 定价当前路由。若 `modelSelection` 的 provider/model 与旧 header 不同，先用切换后的 header 定价并压缩；压缩后仍不低于阈值（或本轮已无合法选区）就抛 `LlmError('MODEL_SWITCH_COMPACTION_FAILED')`，拒绝本次切换，不静默切换。（实现时更正：DSH 已持久化 pending `model/selection`，插件只在请求 header/该被拒 step 保留旧路由，不是永久回滚旧模型。）普通压力只在每次 pre-step 尝试一次，失败/仍超阈值都只记日志并继续本轮，不循环、不回扫。
- **request-error overflow**：只认 `failure.code === CONTEXT_WINDOW_EXCEEDED_CODE`。每个 Agent 最多一次自动 overflow 重试（沿用 Basic 的 `maxOverflowRetries=1`）；成功或 `surface.replaceGeneration` 前进后返回 `{kind:'retry'}`。收到新的 `assistant/message` 或 agent 回到 idle 时清零计数（沿用 Basic 的生命周期）。其他失败原样交给后续 listener。
- **同一选区**：两个救生入口都用 `selectCurrentTurnRange(session, events, payload.turn)`；`compactIfNeeded` 也必须 override 成当前轮语义（或在本类内不再调用）以免继承 Basic 的全历史选区。沿用 `isCompactedCheckpointRange`/`checkTurnRange`，工具对边界必须在 pair 外；不调用 `selectCompactableRange`。本轮已是一个 checkpoint 时会记录 `already_compacted`，不会借救生重写旧 cp。
- **一次尝试与日志**：救生也走 `compactRegion` 的 DSH 事务，加 `createDeadline(signal, timeoutMs)`；失败照常 `classifyFailure`，普通压力不阻断 step，模型切换失败阻断切换。`AttemptRecord.trigger` 增加 `pressure | model-switch | context-overflow`，并增加可选的 `thresholdTokens`、`totalTokensBefore`、`totalTokensAfter`、`belowThreshold`。每个实例只在自己真的尝试时记一次；pre-step/request-error 已有共享事件认领。0.4.2 起轮末 `turn-stopping` 也以完整 payload 认领：首个 engine 成功或失败后，第二实例记 `skipped/claimed_by_other_engine` 即退出、不做第二次摘要；新的 payload 仍是新的合法尝试。直接调用 `onTurnStopping`（没有事件对象）的幂等路径继续记 `already_compacted`。
- **验收范围**：单元测试覆盖阈值上下、旧 cp 原样、工具对边界/大 tool result、无选区/只有 system head/极小轮、摘要不小于原文与 provider 失败不破坏 surface、overflow 仅重试一次并清零、模型切换失败保留旧路由、重入不双压；另加真实 tokenMeter 的隔离 preview 验证。正常轮末验收和旧 cp 字节不变的回归测试不得退化。未能在不重写旧 cp 的前提下恢复时停下报告，不偷偷启用 Basic auto。

#### P2 实现结果与 review 补记（0.3.0，2026-12-18）

- 阈值改为 `pressureThresholdRatio` 配置项（默认 0.8；0.3.0 时非 volatile，0.5.0
  起 volatile 且 schema 为 `[0.01,1]`；必须有限），进共享 control 快照并出现在
  `engine-constructed` trace；生成的
  `cordis.patch.yml`/5 个 preset 补丁显式写 `autoSafety: true` 和
  `pressureThresholdRatio: 0.8`。`safety.ts` 实现预算/阈值/`PressureBudgetError`
  和 `switchedHeader`。
- `PressureBudgetError`（缺失/非法 capacity、reserved 或阈值）普通压力只 warn，
  不抛坏 step；按 agent+target+trigger+消息去重，首条记 skipped attempt
  `reason:'pressure_unavailable'` 和 trace，成功测量后清空。其它非预期压力异常
  仍 warn「continuing the turn」。
- **多 engine**：真实 Web 的宿主层/preset 层 instance 会收到同一个 Cordis payload。
  实现把 overflow 计数、session→agent 映射、两个 event-claim WeakSet、预算告警
  WeakMap 都放模块级；pre-step 在通过 enabled/autoSafety 后认领 payload，overflow
  在共享预算检查后认领。后到 instance 只调用 `next()`，不会重复尝试同一个事件。
  新增经真实 `ctx.waterfall` 的双 engine 回归；直接方法调用不传 event 时保持幂等。
- **取消/超时提交 guard**：`summarize` 的结构化结果和 text fallback 在 await 返回后
  都检查 signal；vendor `region.ts` 原先仅在 `owner===null` 时检查的两处改为无条件
  `signal?.throwIfAborted()`。deadline/父取消晚于流返回也不再 commit。新增忽略
  signal 的延迟流测试：timeout 记 failed/`timeout` 且普通压力 next 一次；父取消
  reject、next 0 次、surface/replaceGeneration 不变。
- 真实验证：turn 5（低阈值 0.016）压力 2 次 + 轮末 1 次；review 修复重装后 turn 6
  用同一真实 `read` 工具轮再验，pressure 把总 token 从 17807 降到 16739（阈值
  16777，`belowThreshold:true`），轮末更新本轮压力 checkpoint，之前所有轮 cp
  summary/replace 逐字节不变。数值、文件及验证脚本见
  [HANDOFF.md](./HANDOFF.md) §5。真实 overflow/模型切换失败/默认 0.8 自然跨阈仍
  未验收，不能把这些合成测试当成 v1 完整证明。

### P3 — 可选增强（P2 之后）

1. 只读原文召回工具（按 seq 从日志取被压原文）。
2. `/reshape:status` 或只读面板：最近压缩前后 token、失败原因。
3. 用户显式触发的全局检查点合并（必须标注会重写旧 checkpoint）；不要自动做。
4. 只有在数据证明需要时才考虑状态账本/多模式/审核板。

## 8. 配置与集成形状（示意，P0b 实测后定）

```yaml
# 设计示意，不是可直接粘贴的 profile patch。
reshape-context:
  enabled: true
  checkpoint:
    schema: turn-checkpoint-v1
    maxOutputTokens: 8192
    maxRepairAttempts: 1
  summaryRoute: inherit       # 或显式 provider/model
  timeoutMs: 60000
  compression:
    scope: current-turn        # v1 固定：只压 turnStartSeq 之后的本轮范围
    autoSafety: true           # 当前轮救生；传给 Basic 的 auto 永远为 false
    pressureThresholdRatio: 0.8
```

集成不变式：

- 默认 `compaction-basic` 的挂载替换为我们的引擎（只有一个 `ctx.compaction`）；保留 `dsh-command-compact` 命令但覆盖其 `compactNow` 选区为当前轮范围。
- v1 不新增 Session 事件类型；`TurnCheckpointV1` 只存在检查点文本里。
- 开发/调试使用独立 profile，不把当前工作 profile 当实验室；验证 HMR 也不改变这一条。

## 9. 首版完成清单（v1；不是 P1 小原型的清单）

- [ ] P0b 的真实挂载验证通过，只有一个 compaction service。
- [ ] P1 每轮只压本轮闭环通过（见 §7 P1 退出条件）。
- [ ] P2 的当前轮压力/overflow 救生通过，或用户明确同意了标注的例外；未通过不发布 v1。
- [ ] 每个 normal turn 有尝试与 outcome；成功时旧 checkpoint seq/内容保持不变，本轮内容变成恰好一个新 checkpoint；`summary_not_smaller` 等 DSH 拒绝不会伪装成功。
- [ ] JSON schema 校验、有限修复、纯文本回退与真实 usage 记录都实现。
- [ ] 取消、超时、摘要失败、提交失败不中断正常轮次；有限尝试，不无限拖死 turn-stopping。
- [ ] 10–20 轮编程任务能凭历次检查点继续；有一条可复现的「压完还能继续写这个程序」验收记录。
- [ ] 日志能解释每个未压缩轮次的原因及上下文增长成本；没有未解释静默跳过。

## 附录：v0.3 → v0.4 关键修正（本表就是变更理由）

| v0.3 的错误/过时设定 | v0.4 修正及证据 |
|---|---|
| 每轮把 system 之后全部 surface（含旧 checkpoint）滚动压成一个；「成功 surface 只有一个检查点」 | 用户目标明确是只压当前轮。改为按 `turn/start` 截选区；探针证明带旧 cp 的历史下新 turn 区间能成功且旧 cp 保留为独立节点。 |
| 信 `inherited Basic.auto=true` 能保留救生而不破坏目标 | auto 的 pressure/overflow 用全历史前缀选择器，模型切换走私有 `compactPressure`；会重写旧 checkpoint。P1 `auto:false`；P2 必须自有当前轮范围救生，不能直接沿用 Basic auto。 |
| 把 `summarize` 当「上一份状态 + 新一轮」的全局合并入口 | 探针打印的输入只有 system + 本轮选区，旧 checkpoint 不可见。改 `TurnCheckpointV1` 为本轮增量 schema；跨轮背景由主模型直接读多个旧 checkpoint。 |
| 「每轮最多一次，失败下轮全量选区自动重试」 | 新触发按每个 `turn-stopping` 调用计一次；turnStart 是稳定边界，旧失败轮不回扫。同一 turn 因 hook 期间新入队而重入时按当前 turn 选区包含上一本轮检查点，不永久跳过。 |
| 把 `selectCompactableRange` 当作可实现「只选本轮」的 API | 探针直接显示它先选旧 checkpoint（`{start:8,end:18}`）；必须自定选区并把合法范围交给 DSH 的 `compactSurfaceRegion`/`compactRegion` 事务。 |
| 「P0 全部待做」 | 核心事务可行性已通过（P0a，见 §7）；此后真实 Cordis 挂载、真实 meter/LLM、多步工具轮、重启后继续和 0.3.0 临时低阈值的当前轮压力成功路径都已验收（见 HANDOFF §5）。当时尚未证明的 overflow/模型切换/默认压力等已由0.10.0脚本化provider真实driver补测；生产provider故障、功能级共存/真实desktop仍未证明，不能称 v1 完整。 |
| 「结果 surface 收敛为 system+一个 cp」作为验收 | 验收改为「旧 cp seq/内容不变，本轮内容恰变为一个新 cp」；上下文长度随地 checkpoint 数增长，这是每轮增量的已知代价，不做暗中 roll-up。 |
