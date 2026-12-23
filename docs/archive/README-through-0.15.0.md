# 历史快照：README（截至 0.15.0）

> 本文件是重构文档前的原文快照，仅供追溯。文内链接和命令可能仍写当时的版本号或根目录路径；
> 当前上手说明请回到根目录 [README.md](../../README.md)，架构与开发入口见
> [docs/README.md](../README.md)。其中“还是完整可用 v1”等判断是当时状态，不代表当前候选版。

面向编程对话的 DSH 插件：每一轮结束后，把**当前轮**的可见消息替换成一个结构化的
`TurnCheckpointV1`；之前轮次已经生成的 checkpoint 保持原 seq、原内容不动。P2 还补上了
只在当前轮生效的 step 前压力救生，以及上下文溢出的最多一次重试。

> 当前是 **0.15.0（摘要事务可见诊断 + 未闭合事务恢复提示）**。会话检查器现在从持久
> `compaction/start → summary → replace → end` 事件折叠出 `lastAttempt`，直接显示最近一次
> 摘要尝试的状态、触发方式、耗时、安全分类后的失败原因/idle timeout 数值、provider/model、
> 摘要字符数、遮罩节点/token 数、DSH usage 与替换 seq。它不新建会话事件或字段，只把
> `reshapeContextInspector` 的 stateVersion 从 1 升到 **2**。**原文错误、rawOutput、
> 摘要正文和 provider 原始负载不会进入投影或浏览器 payload**；日志仍保留原始诊断。
> 中途消失的开始标记不会永远显示“进行中”：之后出现无关持久事件即标为 `interrupted`，
> 且区分替换前（原文保留）与替换后（检查点已写入但缺结束事件）——不会伪造
> `compaction/end`、不会自动回滚、不修改 DSH Session 提交协议或真正的 JSONL 读取器。
> 0.14.0 的只读原文召回、三模式、预览 dry-run、自动/手动/救生预算与事务全部保留。
> 源码测试 **144 项**通过；隔离 preview 真实验收、包哈希与仍有限制见 HANDOFF §5。
>
> 0.14.0（只读原文召回 + 自动 / 手动 / 仅预览 + 上下文检查器）历史说明：新增模型可
> 调用的 `reshape_recall` 工具，让模型在摘要丢失细节时按索引、字面量搜索和 `seq`/`offset`
> 分页找回**已被成功检查点实际遮罩的完整可见原文**。它只读 `session.readEvents()`，
> 不改 surface、检查点、配置或路由，不调用模型，不自动把历史注入当前上下文；不含隐藏
> reasoning、provider `rawOutput`、旧 checkpoint、system、未提交预览候选或命令日志。
> 索引最多 20 个短摘录、搜索仅返回前 5 个命中（并给总匹配数）、每次读取最多 4000 个
> UTF-16 字符。**只读不等于零成本**：工具调用与返回文本由 DSH 正常追加为当前轮的
> `tool/call`、`tool/result`，会占后续请求上下文。0.14.0 当时源码测试 **138 项**通过
> （新增 11 项召回回归）；真实隔离 preview 验收见 HANDOFF §5。0.13.0 的三模式、预览 dry-run 与
> 上下文检查器全部保留。
>
> 0.13.0（自动 / 手动 / 仅预览 + 上下文检查器）历史说明：运行模式成为显式权威字段
> `mode: auto | manual | preview`（volatile）：`auto` 保留轮末、压力/模型切换/overflow
> 救生与 `/compact`；`manual` 关闭所有自动入口，只允许 UI「整理最近一轮」或 `/compact`；
> `preview` 关闭自动入口并拒绝提交，只通过 UI 或 `/reshape-preview` 返回严格 dry-run
> 候选。旧配置无 `mode` 时沿用迁移（`enabled:true→auto`、`false→manual`）；新写入同时
> 维护 `enabled` 镜像，但行为由 `mode` 决定。新增只读会话投影
> `reshapeContextInspector`：折叠 committed 事件，展示当前 surface、最近一次成功替换的
> before 原文 / after checkpoint、遮罩 token、provider/model 和 pending 元数据；不复制
> reasoning 内容或 provider 原始响应。输入栏旧二元开关已替换为会话检查器对话框，含三模式
> 选择、手动/预览操作与错误/拒绝/忙状态反馈。预览不改动模型上下文、不 flush/replace
> surface、不提交检查点，也不写 projection/localStorage，不能直接应用；切手动后需重新
> 生成/提交。**普通命令日志是例外**：DSH 会追加 `command/run` 与带完整候选文本的
> `command/done`（不属于模型上下文，不在 inspector surface 中）；刷新后客户端候选消失。
> 本版不改摘要
> schema/预算、选区或事务提交不变量，只新增预览专用只读路径。当时源码测试 **127 项**通过。
> 摘要语义卫生（system 提示、修复诊断计数）从 0.12.0 完整保留，详见 HANDOFF §5 与 DESIGN。
>
> 0.11.0（简化控制页操作）。打开左侧栏 **重塑上下文** 后，默认只需要看
>「日常使用」：自动压缩与压力救生仍是两个点选即保存的开关；摘要详略只留一个下拉，
> 选完立即保存，不用再按“保存”。其余五个预算/超时/修复/阈值字段收进默认折叠的
>「高级参数（可选）」，需要时展开仍可精确设置和用 `Ctrl/⌘+S` 保存。
> 如果参数被改过或关掉了安全开关，可一次点击「恢复推荐设置并保存」：它在一个原子
> 表单写入中恢复六个推荐参数并重新开启自动压缩与救生；被宿主拒绝时原值不动、按钮可重试。
> 高级参数有未保存草稿时，快速详略选择不会覆盖它，并提示先保存或放弃。
> **0.11.0 只改 `src/client.js` 的页面组织/交互、测试、版本与文档；引擎、schema、摘要
> 请求、事务、持久化格式和安全不变量不变。** 测试 **108 项**通过；最终包在隔离 preview
> 的 15 阶段真实浏览器复验见 HANDOFF §5 的 0.11.0 小节。真实 desktop 未触碰。
>
> 0.10.0 是**真实故障与边界验收加固版**：运行时仍与 0.9.0 字节相同，用隔离 preview
> 的受控 provider wire 补实了失败、超时、Stop、overflow、默认压力、模型菜单拒绝、
> 手动失败和自动摘要 start-only 硬杀恢复证据。源报告与限制在
> `.preview/qa-0.10.0-fault/` 和 `.preview/main-0.10.0-delivery.json`；测试当时为106项。
> 0.8.0 的自适应摘要预算与三档压缩程度
> 继续保留，两个实时 volatile 配置：
> `summaryBudgetMode` 默认 `auto`，根据当前轮原文规模在用户配置的上限内决定本次摘要
> 的实际 `maxTokens`；`fixed` 则精确沿用上限，兼容旧行为。`compressionLevel` 默认
> `balanced`，可切到 `light`（保留细节）或 `deep`（极简）。档位只改摘要提示中的
> **软目标**（约原文的 25% / 15% / 8%，参考上限 2048 / 1536 / 768 tokens），不会
> 降低硬预算或绕过严格 schema；实际长度不保证精确等于目标，也不能保证模型一定按档位
> 写得同样短。
>
> 自动模式公式：`effective = min(configuredCeiling, max(3072, ceil(sourceTokens / 4)))`，
> 最高仍为 8192。`sourceTokens` 只估算本轮非 system 原文；取 DSH token meter 与该
> 段序列化字符数/2 的较大值，补足固定启发式对 CJK 的低估。固定上限始终是硬上限，
> 低于 3072 时也不会被地板抬高。首次结构化摘要、JSON 修复和纯文本回退共享同一个
> plan；关闭自动轮末、只压当前轮、旧 checkpoint 与事务语义均未变。
>
> 0.9.0 起把**已选定的预算 plan** 带到失败诊断里。路由成功、首次 provider 调用之前，
> 纯可选 `SummaryBudgetObserver` 会收到冻结的 plan；engine 以本次尝试的
> `AbortSignal` 为 WeakMap key 暂存，因此在 provider/校验/缩小/提交/持久化失败、超时、
> 取消、manual `compactNow` 错误被包装等路径，`outcome:"failed"` 仍带
> `summaryBudgetMode`、`compressionLevel`、`sourceTokensEstimated`、`summaryTargetTokens`、
> `summaryEffectiveMaxTokens`、`summaryConfiguredMaxTokens` 六个字段。没到“路由成功并
> 通知 plan”就失败的路径（如 disabled、无选区、`no_route`）不带这些字段，不会把未实际
> 发出的预算伪装成调用证据。观察者同步抛错或异步拒绝都被丢弃，且 plan 被冻结；诊断
> 永远不改变摘要、错误类型或提交事务。当时的106项测试继续覆盖该诊断契约。
>
> **0.10.0 实机证据的边界**：使用只装在隔离 preview 的 `fault-lab` 测试适配器，
> 通过真实 Web composer、模型菜单、Stop、`/compact` 与 DSH agent loop 驱动已安装的
> 0.9.0 运行时；provider 的回复、usage、延迟、失败和 synthetic contextWindow 是脚本化
> 输入，**不是生产 provider 故障或真实 DeepSeek 模型计费**。七个场景的 trace、provider
> 调用、解码后的持久 session 和 UI 截图，以及另一次临时副本的硬杀恢复记录，见 HANDOFF
> §5 的 0.10.0 小节和 `.preview/qa-0.10.0-fault/`。最终 0.10.0 包重新安装到隔离 preview，
> 13 阶段真实浏览器验收通过（`UX_0_10_0_OK`，相关浏览器错误 0）。真实 `desktop` 未动。
>
> 0.10.0 及以前控制页直接展示全部六个参数：两个下拉和四个数值字段；概览也显示
> **已保存**的预算方式与压缩程度。真实浏览器曾验证下拉草稿、保存、刷新保持、切回推荐值、
> 其他字段保存后政策不漂移、窄列不溢出；隔离 preview 的一次真实模型轮末以 `auto/balanced` 成功
> 压缩，trace 记录原文估算 2434、软目标 365、实际上限 3072（配置上限 8192），
> `compaction/summary` 也记录 `maxTokens:3072`、输出 250 tokens。
>
> 0.7.0 的独立设置页与主侧栏入口、0.6.0 起的两列响应式控制页、未保存徽标、
> `Ctrl/⌘+S`、首个错误字段聚焦、保存/切换期的
> `aria-disabled`/`aria-busy` 防重入与焦点保持、卸载保护和离开确认均保留。页面入口为
> 左侧栏 **重塑上下文** → 中央主列，已安装插件描述页只保留说明；「设置 → 重塑上下文」
> 和对话输入栏快捷开关仍共用同一 Host 快照。
>
> 0.5.0 已把 `autoSafety` 与 `pressureThresholdRatio`（1–100%，可小数）接入共享实时
> 快照：保存后写入当前 profile，对各宿主/preset engine 生效，无需重启。0.4.2 的
> 多 engine 轮末失败去重、0.4.1 的真实 P11 长轮修复与 0.3.0 的当前轮压力/模型切换/
> overflow 保护均保留；真实 preview 已有0.5.0的控制面/自动轮及0.6.0的控制页复验和
> 一次真实0.6.0自动轮末。0.10.0 已通过受控测试路由真实运行 overflow 重试、模型切换
> 拒绝、失败/超时/Stop；与其它完整压缩插件的功能级共存仍不受支持，真实 desktop
> 安装也未验收。它还不是完整可用 v1。先在隔离的测试 profile 里用，**不要**直接装进
> 正在对话的 `desktop` profile。开发状态和下一步见 [HANDOFF.md](./HANDOFF.md)，完整
> 设计见 [DESIGN.md](./DESIGN.md)。

## 它做什么

- 在 `agent/turn-stopping`（DSH 真正 await 的轮末钩子）中，按 `turn/start` 截出本轮
  选区；一轮里的多个工具 step 只算一轮。
- 摘要模型只看到 system head 和本轮消息；输出经严格 JSON 校验，最多修一次格式，
  仍失败则回退到同路由、同输出预算的纯文本摘要。三个摘要调用都使用该实际路由
  `resolveModelInfo()` 声明的最低推理档（preview 的 Flash 为 `Low`）；如果 provider
  不提供 reasoning 元数据，就保持 adapter 默认，不硬编码某个模型档位。
- 通过 DSH 自己的 `compactSurfaceRegion` 事务提交：`compaction/start` →
  `compaction/summary` → 带 `surfaceOp: replace` 的 checkpoint →
  `compaction/end`。插件不新增 Session 事件。
- 0.14.0 由主 engine 向模型注册一个只读工具 `reshape_recall`，弥补检查点必然丢掉的
  精确措辞：模型显式调用才返回被 committed checkpoint 遮罩的可见原文；它不是自动
  注入，也不是回滚、合并或重写旧检查点。
- 覆盖 `compactNow`，让 `/compact` 也只压最近一个轮次的范围；已收紧的轮次返回空。
- `agent/pre-step` 压力：按将要使用的路由的 `contextWindow` 计算预算（默认 80%，并为
  输出预留 64K headroom 和 `maxTokens`）。达到阈值时只压当前轮的 surface suffix；普通
  压力压缩失败或压完仍超阈值只记 warn，不中断 step。每次 pre-step 只尝试一次，不循环。
- 模型切换也走 pre-step：先按新路由定价并只压当前轮；压完仍不够、或本轮已无合法
  选区时抛出 `MODEL_SWITCH_COMPACTION_FAILED`，这次 step 不切到容量不足的模型。
  注意 DSH 已持久化 pending `model/selection`；本插件只在请求 header 和该被拒 step
  保持旧路由，不能把失败描述成永久回滚旧模型，需要重试或另选可用模型。
- `agent/request-error` overflow：只认 `CONTEXT_WINDOW_EXCEEDED`。宿主层和 preset 层
  的多个 engine 共用每个 Agent 的一次自动重试预算（模块级 WeakMap），同一事件也只
  尝试一次；只有当前轮 surface 真的被成功替换（`replaceGeneration` 前进）才返回
  `{kind:'retry'}`，其它失败和其它错误原样交给后续 listener。新的 assistant 回复或
  idle 后清零重试计数。
- 所有救生入口与轮末共用同一个当前轮选区（`selectCurrentTurnRange`），不调用 Basic 的
  全历史 `selectCompactableRange`。上一轮及更早的 checkpoint 不被重写；同一未结束轮次
  再次压力压缩时，只可能更新本轮自己的 checkpoint，新 step 若再次越过阈值会按新事实
  重新评估。

## 交互入口

- **输入栏「重塑上下文 · 自动 / 手动 / 仅预览」不再是二元开关**：点击打开当前会话的
  检查器对话框。顶部是同一 Host config form 的三个显式模式单选，选后立即保存
  `mode`，并同步维护兼容的 `enabled` 镜像。读配置失败或未就绪时入口禁用在原焦点，
  不会伪造模式；配置只读仍可打开检查器看上下文，但模式控件不可改。
- **自动 `auto`**：沿用轮末检查点，并按 `autoSafety` 继续当前轮压力、模型切换保护和
  overflow 最多一次重试；`autoSafety` 仍可独立关闭，关闭只去掉救生，不关轮末。
  `/compact` 显式命令仍可用；检查器在自动模式只显示当前上下文和已应用对照，不提供
  “立即压缩”按钮或隐藏的自动手工触发。
- **手动 `manual`**：轮末、压力、模型切换和 overflow 的自动入口全部不触发，也不调用
  摘要模型；检查器出现「整理最近一轮」按钮，或在输入框用 `/compact`。两者走同一
  `compactNow` 与原有当前轮选区、预算、校验、严格缩小检查、事务提交和已检查点保护。
  不生成预览缓存；已有 checkpoint 和错误/取消不提交的行为不变。
- **仅预览 `preview`**：轮末和救生也不自动触发；`/compact` 明确拒绝并记日志，不提交。
  点「生成预览」或执行 `/reshape-preview` 只走 **dry-run**：用与手动相同的最近一轮、
  摘要预算/路由、严格 schema、一次修复/纯文本回退和 framed shrink 检查，并返回候选
  checkpoint 文本。不 append、不 flush、不替换 surface、不调用 `recover`；因而不产生
  compaction 事件或持久化投影变化，也不写 localStorage。候选只保存在当前客户端组件
  内存，刷新/卸载即失；不能直接“应用”，要切到手动后重新生成并提交。**命令日志例外**：
  真实 gateway 会追加普通 `command/run`、`command/done` 两条会话事件，后者的 `data.text`
  保存完整预览输出（含候选检查点）。它们是 DSH 的命令审计记录，不产生 `surfaceOp`、
  不进入模型上下文或 inspector 投影；因此不要把这叫“零会话写入”。界面成功提示会明确
  说明上下文/检查点未改动，同时命令和候选记入会话日志。
- **检查器（会话级，只读）**：读取 Host 折叠好的 `reshapeContextInspector` 投影与
  已有 `contextPressure`。展示当前 committed surface 每节点的类别、seq、字符数和可见
  摘录；可展开查看正文。每个节点最多复制 6000 字符，summary/checkpoint 最多 16000；
  超限明确标“已截断”并保留原文长度。未知/不可显示的 reasoning 不复制内容，只展示
  隐藏字符数。工具的调用输入只在已存可见文本内展示，不读原始 payload、不导出完整
  provider 响应。
- **对照而不猜**：最近一次成功替换会保存当时被遮的原始 surface 节点（before）和新
  checkpoint（after），检查器以两列显示原文 vs 压缩后检查点、遮罩 token 数和摘要
  provider/model；这是只读展示，不是回滚。需要原文措辞时，模型可显式调用下一节的
  只读召回；检查器摘录本身不会自动成为模型输入。预览时左列是**当前** surface，
  右列是候选 checkpoint；它不覆盖已应用对照，切换模式或成功后清掉候选。无投影/尚无
  摘要时显示明确空态，不把“还没收到投影”误写成“上下文为空”。
- **最近一次摘要尝试（0.15.0）**：检查器顶部显示由持久生命周期事件重建的 `lastAttempt`，
  即使摘要失败、超时或中断也有记录。成功时显示 provider/model、摘要字符数、遮罩
  节点/token、elapsed 和数值 usage；失败只显示安全 reason（如 `timeout`）、解析出的
  idle timeout 毫秒数和 elapsed，不显示原始 provider 错误。无结束事件时不会假装成功：
  后续无关持久事件将旧的 `running` 标为 `interrupted`；已写 replace 的中断明确提示
  检查点已进入 surface 但缺少干净收尾。该卡只读 committed 日志，不覆盖从未进入事务的
  preview/skipped 尝试（那些仍以即时操作反馈和 trace 为准）。
- **保存与并发**：设置页的模式单选与检查器模式单选写同一个快照；在途有
  `aria-busy`/`aria-disabled`、同步锁和拒绝重入。手动/预览动作经 DSH 官方
  `remote.commands.execute(sessionId, '/compact' | '/reshape-preview', [])`，忙时由
  maintenance 锁拒绝，客户端显示原错误或未知结果，不会先宣称成功再补。设置页开关、
  摘要详略、高级草稿、校验、`Ctrl/⌘+S`、恢复推荐设置、离开保护、焦点保留和卸载保护
  都保留；有未保存高级草稿时模式单选被阻止并提示先保存/放弃。
- **旧配置可迁移**：没有 `mode` 的旧 patch 按 `enabled:true → auto`、
  `enabled:false → manual` 解释；`mode` 一旦存在就是权威字段（非法值校验失败），
  不再被旧 `enabled` 覆盖。新写入同时维护 `enabled`（auto 为 true，其他为 false），
  但引擎判断以 `mode` 为准。`preview` 不是持久化临时开关：它是明确的运行模式，重启后
  仍为仅预览，直到你改模式。

## 只读原文召回 `reshape_recall`（0.14.0）

模型遇到“摘要只记得意思、不记得准确写法”时，可以主动发现并读取历史原文。普通用户
无需手动复制检查器文本，也没有新的设置项：工具随主 engine 注册，所有模式都可用，
不会触发摘要或提交。

| 调用 | 用途 | 边界 |
|---|---|---|
| `{}` | 列出可召回原文索引：`seq`、`category`、`sourceKind`、可见/隐藏字符数、短摘录、`total`、`hasMore` | 最多展示 20 个；无 query 的 `offset` 非法 |
| `{query:"原文中的字面词"}` | 不区分大小写、按字面量子串搜索**完整可见原文**，每条给命中次数与命中附近摘录 | 原始 `query` 最长 200 字符（去空白后搜索）；最多 5 条并给 `totalMatches`/`hasMore`；不能与 `seq` 同用 |
| `{seq:8,offset:0}` | 读取索引/搜索返回的 `seq` 的完整可见原文页 | 单页最多 4000 UTF-16 字符；`hasMore:true` 时用 `nextOffset` 继续，末尾的 `nextOffset` 为 0；`seq` 必须从工具结果取，不要猜 |

规范化输出是 `kind: index | search | read | not_found`；渲染给模型的是简明文本，明确
告诉它摘录不是当前上下文、如何搜索/翻页、哪些内容永不返回。非负整数、超长 query、
`seq`/`query` 冲突等非法输入由工具失败返回，不中断整轮。

**可召回的精确边界**：只有 `compaction/summary` 后**紧邻**一条 `category:checkpoint`
的 `surfaceOp.replace` 时，其 `shadowedSeqs` 才算成功遮罩；再排除当前 surface 上仍可见
的 seq、缺失 seq，以及 `system/checkpoint/other` 类别。只保留 `user/context/assistant/tool`
中至少有一个可见字符的消息。索引/搜索/读取使用与检查器相同的可见文本渲染、但取消
6000/16000 的展示截断；文本块按原样拼接，图片是占位符，工具调用是可见名称/输入
描述，其它有文本的块加类型标记。`reasoning` 不计入、不返回，只保留隐藏字符数；
provider 原始输出、失败摘要的 `rawOutput`、未提交候选、命令日志和 checkpoint 正文
都不是可召回“原文”。当前 surface 未压缩的消息也不算。

**只读契约与成本**：`src/recall.ts` 纯函数收集/索引/搜索/读页；工具的 `execute` 仅用
`exec.agent.session.readEvents()` 与当前 `surface.nodes`，检查 `AbortSignal`，不写事件、
不调 LLM、不改配置/projection。DSH 会像任何模型工具一样追加本轮 `tool/call` 与
`tool/result` 并交给下一 step，所以召回文本进入的是**新的一轮当前上下文**，会增加
tokens；它不会恢复或替换旧上下文节点。真实 0.14.0 验收中的 3 次只读调用因此留下
正常 tool 事件，而摘要/检查点数不变、两个旧 checkpoint 仍在 surface。详见
[HANDOFF.md](./HANDOFF.md) §5 的 0.14.0 小节。

## 主入口与设置页

- **主入口：左侧栏 → 重塑上下文**：全局 `sidebar.panellist` 注册独立条目（id/key 为
  `reshape-context`，order 30，16px currentColor 图标，label 随 locale 读取
  `navTitle`）；`main` 面板渲染完整控制页。插件描述页仍只展示说明/README，没有
  输入控件；不注册 `plugins.tab`。
- **设置 → 重塑上下文** 仍用同一完整控制页；输入栏检查器也读同一 live snapshot。
- 完整控制页首屏「当前生效」只读 accepted：模式、压力救生、阈值、预算方式、摘要详略。
  三个模式单选点选即存，互斥且覆盖 `auto/manual/preview`。“压力与溢出救生”可单独
  保存；它只在自动模式实际生效。`compressionLevel` 仍是 `light/balanced/deep` 即点
  即存，只改摘要提示软目标，不保证实际长度、不改硬预算/schema。
- **高级参数（可选）**仍默认折叠：摘要输出预算方式、最大输出、尝试超时、修复次数、
  压力阈值（1–100%，可小数，提交为 `[0.01,1]` 比例）。有未保存草稿时保护不覆盖；
  非法输入会标字段、聚焦首个错误并阻止保存；`Ctrl/⌘+S` 保存，「还原修改」丢草稿。
- 「恢复推荐设置并保存」仍一次原子 `form.mutate`：写回六个推荐参数，并把模式设为
  `auto`、兼容 `enabled` 设为 true、`autoSafety` 设为 true；仅写与 accepted 不同的项。
  被宿主拒绝则不改 accepted、不清草稿并可重试；已是推荐配置则禁用。
- 所有写入经 Host 的共享 config form，对之后的轮次实时生效，各 preset engine 从宿主
  共享快照读同一决定，**包括显式 `summarizationProvider/summarizationModel`**：
  primary 的自动/预览与 follower 的内置 `/compact` 手动事务不会各走一条模型路由；
  不用改 YAML 或重启。`auto` 仍必须为 false；摘要路由仍只在 profile patch 配，界面不暴露。


## 当前状态

已有：自动轮末入口、结构化检查点、有限修复、纯文本回退、当前轮 `/compact`、配置
校验、诊断日志、五个内置 preset 的 provider 覆盖补丁、0.2.0 的交互控制页（实时
开关、参数表单、校验与保存反馈）、0.3.0 的当前轮 pressure / model-switch /
overflow 救生（含共享控制快照中的 `autoSafety` 与可调 `pressureThresholdRatio`），
以及 0.4.0 的对话输入栏快捷开关（当时还加过插件页顶层标签，0.6.1 已移除该误用）。
0.4.1 增加摘要
最低推理档选择，并把默认及随包 preset 的 `maxOutputTokens` 从 1600 提高到 8192；
实际结构仍由 `TurnCheckpointV1` 的字段上限约束。0.4.2 增加 `turn-stopping`
事件的共享认领：同一个 payload 只让首个 engine 做摘要尝试，成功或失败后的第二
实例都不再重复调用；新事件仍可重试。0.5.0 把 `autoSafety` 与
`pressureThresholdRatio` 改为 volatile 并接入完整控制页：独立救生开关和百分比阈值
保存后各个 engine 从同一快照实时看到，无需改 YAML 或重启。0.6.0 在客户端补齐
当前生效概览、带单位的两列参数、未保存提示、恢复推荐值、快捷保存、错误聚焦、
忙碌期间的焦点/防重入、卸载保护与离开确认；不新增 Host 状态投影或遥测。0.6.1
曾把控制页嵌入标准已安装插件配置页（`plugins.bundle.config`，key 为包名）并保留
设置分区，撤销 `plugins.tab` 的目录标签注册。0.7.0 按用户确认把设置页与描述页彻底
分开：新增全局侧栏 `sidebar.panellist` 条目与同名 `main` 独立页面，移除
`plugins.bundle.config`，保留 `settings.section` 与对话开关；并修复容器查询未生效
导致窄主列仍强制两列的问题（`container-type:inline-size`，≤600px 单列）。0.8.0
新增自适应输出预算与三档软目标：`summary-policy.ts` 统一计算 plan，
`summarize.ts` 在首次、修复、回退路径使用它并记录预算字段；配置层与共享快照把
`summaryBudgetMode`、`compressionLevel` 实时传给所有 engine。仍不新增 Host 状态投影、
遥测或 provider/model 表单；`auto:false`、轮末/救生选区与事务不变量不变。0.9.0
不新增设置项、状态投影、遥测或 provider/model 表单；只增加上述失败/取消预算诊断、
冻结与 best-effort 观察者边界、异步 rejection 防护与对应回归。共享预算公式、软目标
比例、选区、事务和成功 `observationTrace` 均未改变。0.11.0 只简化控制页：两开关
和摘要保留程度成为日常可见的即点即存控件，其余五项进入默认折叠的高级区，并可用
一次点击恢复全部推荐设置（含两个开关）。Host 状态投影、引擎、schema、公式不变。
0.12.0 只改摘要提示的角色/内容、证据标签、成功 trace 的计数可见性以及测试/版本/
文档：`summarize.ts` 用 `createSystemMessage(prompt)` 把 CHECKPOINT_PROMPT 和修复
提示作为末尾 system 指令发送，保留原 `input.messages` 会话前缀，不再追加伪 user
消息；不改变 toolHistory、请求路由、预算、超时、重试、TurnCheckpointV1 结构、
验证器、引擎状态机或持久化。新增计数让后续比较本地模型的首次通过率/修复率有据
可查，但不改修复次数或任何失败路径。

0.13.0 在 0.12.0 之上新增显式三模式与只读展示：`config.ts` 以 `mode` 为权威并
派生 `enabled`，`control.ts` 快照暴露 mode；手动和预览不触发自动保活，预览走
`previewSurfaceRegion` 的 dry-run（复用真实 prepare/摘要/校验/缩小检查，不提交、不
recover），主 engine 注册一次 `/reshape-preview`。新增 `src/inspector.ts`，以只读
`reshapeContextInspector` 投影折叠当前 surface 和最近提交的替换；配置页增加模式单选，
输入栏增加检查器对话框与对照/当前上下文/截断/隐藏 reasoning 计数。发布默认 patch 与
五个 preset 显式写 `mode: auto` 并保留 `enabled: true` 镜像。

0.14.0 在 0.13.0 之上新增模型可调用的只读原文召回：`src/recall.ts` 只收集 committed
summary 紧邻 checkpoint replace 的实际遮罩原文，提供有界索引、字面量搜索和
`seq`/`offset` 分页；`src/inspector.ts` 增加无展示截断的可见文本提取（仍不返回
reasoning），主 engine 通过 DSH `tools.register` 只注册一次 `reshape_recall`。输入栏
检查器提示补一行可召回入口说明；没有新设置、投影、事件类型、摘要/schema/预算改动，
不改 0.13.0 的三模式和预览事务不变量。`@deepseek-ai/dsh-tools` 作为已有 DSH 兼容版本
`0.3.0-rc.4` 的可选 peer/dev 依赖列入元数据，运行时实际工具注册由隔离安装实测。

已验证：

- `npm.cmd test`：138 项通过（新增 11 项召回纯逻辑/工具/主 engine 单注册回归）；
  `npm.cmd run typecheck` 通过；`npm.cmd run verify`
  串起 typecheck、干净构建后的全量测试、pack 和发布包检查。构建先删 `lib`，构建配置
  `noEmitOnError`，避免旧编译物导致假绿；发布检查核对两处 lock 版本、client 源码/产物
  字节一致、无零字节根文件、三份文档当前版本、tgz 必需/允许条目；同一入口见
  `.github/workflows/ci.yml`（Node 24，本地无 git 元数据时该 CI 不会自行运行）。
- 多 engine 的真实 waterfall 接线、宿主/preset 共享 overflow 重试预算与事件认领、
  失败 `turn-stopping` 不重试、摘要超时/轮次取消后拒绝提交、非法容量只诊断一次，
  都有回归测试。
- **真实 0.14.0 只读召回验收**：隔离 preview 中已有两轮/两个 committed checkpoint 的
  真实会话上有 9 个可召回原文。真实云模型按提示依次调用 `reshape_recall({})`、
  `{query:"一句话结论"}`、`{seq:8,offset:0}` 三次，结果均非错误，最终正确回答原文
  开头的要求、读取 seq 8 和总节点数 9；639 字符的 user 原文与完整可见文本逐字一致。
  实际 2 个 reasoning 块（9561 字符）没有专属片段泄漏到返回文本，provider rawOutput
  亦无返回。预览模式下摘要/检查点仍各 2，旧 checkpoint seq23/53 仍在 surface，
  9 个遮罩原文没有被放回 surface；只有 DSH 正常的 turn/tool 追加和 system 刷新。
  证据与限制见 HANDOFF §5 的 0.14.0 小节。
- 隔离 Web profile：`--dump-config` 中五个内置 preset 的压缩 provider 都已换成
  `dsh-reshape-context`，profile 可以启动。`--dump-config` 里只有 1 个宿主层
  `reshape-context-compaction` 行（另有 5 个 preset 内部行）。
- 隔离 Web profile 的 GUI 冒烟（headless Chrome）：设置 →「重塑上下文」正常显示，
  开关切换和参数保存都落到隔离 profile 的 `cordis.patch.yml`，刷新后仍保持；非法输入
  被客户端截住并标红，还原修改可恢复草稿；浅色/深色主题都已截图核对，未出现 Console
  异常或 slot 崩溃。此轮没有在 GUI 中跑真实模型对话。
- **真实 preview 的 0.4.0 入口验收**：插件页标签条实际出现「已安装 / 重塑上下文」，
  点击标签能打开完整控制页；对话输入栏的开关在 DOM 上是 `role="switch"`。从对话开关
  关闭后，preview profile 的 `cordis.patch.yml` 出现 `enabled:false`，刷新页面仍为关；
  在插件页看到同一个关态，再从插件页的开关开启后，返回对话开关同步为开，配置恢复
  默认（移除显式 override）。设置弹窗里的原「重塑上下文」入口仍可用。开关在请求期间
  保持焦点，执行 `aria-busy`/防重入；查看 [HANDOFF.md](./HANDOFF.md) §5 的 0.4.0
  验收小节与 `.preview/shot-0.4.0-{conversation-styled,plugins-tab,reshape-tab,final-conversation}.png` 截图。
- 临时 `DSH_HOME` 的隔离 headless profile + 真实模型：连续两轮简单文本对话各生成
  一个 checkpoint（seq 23、42），第一轮 checkpoint 原样保留，最终 surface 为
  `[31, 23, 42]`；用了真实 `tokenMeter` 和摘要模型。
- **真实 Web preset GUI（2026-12-18，0.2.0）**：在隔离 `preview` profile 的可见 Chrome 里
  用已登录账号连续跑 4 个 completed turn——简单问答、`write/read/pwsh` 多步工具轮、
  仅凭旧 checkpoint 回忆、重启 preview server 后再读文件确认。每轮只压本轮，旧
  checkpoint（summary 和 user replace 事件）逐字节未变；turn 2 的 JSON 修复重试成功；
  turn 4 在服务器重启后仍成功压缩。证据见 [HANDOFF.md](./HANDOFF.md) §5。
- **真实 P2 压力救生（2026-12-18，0.3.0）**：仍用隔离 `preview` 的同一个真实会话，把
  `pressureThresholdRatio` 临时降到 `0.016`（真实 `contextWindow=1048576`，阈值
  `16777`）后发一个会调用 `read` 的普通工具请求。turn 5 发生 2 次 step 前 pressure
  压缩，再在轮末压缩一次；旧轮 checkpoint 的 seq `25/26、65/66、83/84、109/110`
  逐字节未变，所有 turn 5 的 `shadowedSeqs` 都 >= turn 5 的 `turn/start` seq 115。
  审查修复后重新打包、重装，在同一会话又发了一次真实 `read` 工具请求（turn 6）：
  pressure 在 seq `170–178` 压缩 6 个节点（before `17807` → after `16739`，阈值
  `16777`，`belowThreshold=true`），轮末压缩 `183–191`，旧轮 checkpoint 的 summary/
  replace 仍逐字节不变。验收后已恢复默认 `0.8` 并重启。证据见
  [HANDOFF.md](./HANDOFF.md) §5。
- **真实 P11 长轮与 0.4.1 修复（2026-12-18）**：通过 preview GUI 让 DSH 自己为
  `P11-SuperApp/SA` 做了 dbadmin 多条件 OR 列筛选：1 个 turn、89 个 step、编辑 5 个
  文件，DSH 报 smoke OK，我方独立复跑也得到 `SMOKE OK`/退出 0。该轮有 193 个节点、
  163605 token；0.4.0 在轮末两次尝试（宿主/preset 两个 engine）都因
  `MAX_TOKENS` 截断而 primary+fallback 失败，没有生成检查点。0.4.1 重装后对**同一个
  真实轮次**执行 `/compact`：11.3 秒成功，`json_repair` 2 次，摘要 usage 的
  `outputTokens=1485`（旧上限 1600 已贴近），生成 seq 703 的 checkpoint、seq 704
  `surfaceOp.replace(8..686)`，UI 从 19% 降到 4%；原日志 seq 8..686 仍在只被遮住。
  同一真实会话随后由网页发第二条 P11 多列排序指令时，账号返回
  `ACCOUNT_QUOTA`/402，未获得模型输出也没有触发轮末；这是保留的历史失败。
  详细证据见 [HANDOFF.md](./HANDOFF.md) §5。0.4.1 的证据文件（本地 `.preview/`，未提交）：
  `p11-session-after-compact-0.4.1.jsonl`、`reshape-trace-ui-0.4.1.ndjson`、
  `shot-p11-compact-0.4.1.png`；失败快照是 `p11-session-after-turn1.jsonl`、
  `p11-turn1-reshape-trace.ndjson`。第二次消息的账号余额失败快照是
  `p11-session-after-turn2-quota-failed.jsonl`、`shot-p11-turn2-quota-failed.png`。
- **拆成短轮后的真实自动验收（2026-12-18 晚，仍是 0.4.1）**：继续时 DSH 在会话内
  显示 `model-selection` 从 `deepseek-account/deepseek-flash` 切到
  `deepseek-official/deepseek-flash`，请求不再被 402 挡住。按用户要求不再给单个
  turn 塞大任务，同一 P11 会话依次只发了 3 个窄任务：47 秒写
  `P11-SuperApp/应用开发经验.md`（只新增该文档，118 行/11891 bytes/7 节）、
  1 分 48 秒只做 store 多列排序契约、4 分 11 秒接入可见的排序对话框与测试/README。
  三次轮末都由 0.4.1 的**自动 `turn-stopping`** 成功，无需手动 `/compact`：
  turn 3 `4.16s`/10 节点/9300 shadows token、before 17409→after 8672；
  turn 4 `5.89s`/23 节点/27924、36596→9551；
  turn 5 `7.84s`/83 节点/63529、73080→10422。三次都是 `structured` 且首次成功
  （`attempts:1`），摘要实际 `outputTokens` 为 1007/1484/1589；第二 engine 都是
  `already_compacted`、0ms、未调用 LLM。每次旧 session 快照的全部行逐字节保持，
  turn 5 后 UI 为 3%。P11 多列排序的 store 与 UI 两个短轮均由 DSH 实现，我方在
  每轮后独立复跑 smoke：退出 0、`SMOKE OK`。证据见 HANDOFF §5，本轮快照
  `p11-session-after-turn3-doc-short.jsonl`、`...turn4-store-short.jsonl`、
  `...turn5-sort-ui-short.jsonl`，截图 `shot-p11-turn3-doc-auto-compact.png` 等。
- **0.4.2 失败去重回归与真实自动轮（2026-12-18 晚）**：0.4.0 的真实失败 trace
  中，同一 `turn-stopping` 被宿主/preset 两个 engine 各做一遍 structured+fallback
  （两次失败 13517ms / 13207ms）。0.4.2 按完整事件 payload 在第一个 await 前认领；
  真实 Cordis `ctx.serial` 双 engine 测试证明首实例失败后第二实例零调用，而新
  payload 可以重新成功。隔离 preview 只装 0.4.2 后的真实 turn 7（P11「开发库」UI
  短轮，167 steps/约1m43s）自动压缩成功：15431ms、46 节点/26339 token、
  surface 37539→12584、`json_repair`/2 次尝试；第二 engine 的 trace 是
  `skipped/claimed_by_other_engine`、0ms、无摘要调用。该轮旧快照全部 1253 行
  逐字节保持为新快照（1403 行）前缀，旧 checkpoint 未动。固定 trace
  `.preview/reshape-trace-ui-0.4.2-turn7.ndjson`，快照
  `.preview/p11-session-after-turn7-devlib-ui-short.jsonl`，截图
  `.preview/shot-p11-turn7-devlib-ui-auto-compact.png`。随后 turn 8（UI 回归测试，
  7057ms、22 节点/14930 token、27514→13194、`json_repair`/2）和 turn 9（README，
  5019ms、14 节点/8052 token、21246→13887、`structured`/1）也自动成功，第二 engine
  每次仍是 0ms 的 `claimed_by_other_engine`；快照依次为 1483/1536 条且旧前缀不变，
  固定 trace `.preview/reshape-trace-ui-0.4.2-final.ndjson`。真实轮验证的是成功路径，
  0.4.2 运行时没有刻意制造模型失败；失败不重做由回归测试直接证明。
- **0.5.0 控制面落地与真实自动轮（2026-12-18 晚）**：只在隔离 preview 更新。实际
  Plugins → 重塑上下文页出现两个 `role=switch`（enabled、autoSafety）和四个输入；
  初值 true/true、8192/60000/1/80%，与 trace engine-constructed 一致。点击
  autoSafety：反馈「已保存，压力与溢出救生已暂停。」，profile patch 写
  `autoSafety: false` 且 enabled 仍 true；把阈值输入改成 62.5 并保存，patch 写
  `pressureThresholdRatio: 0.625`，刷新后两个值仍显示 false/62.5。随后通过 UI 恢复
  autoSafety true、阈值80，patch 的 reshape override 整体消失。验收后发一个无工具
  短轮 turn 10：1147ms、4 节点/191 token、surface 14078→14047、structured/1，
  第二 engine `claimed_by_other_engine`/0ms；快照1536→1555行且全部旧行逐字节保持
  前缀，UI显示10轮183步与3%。真实轮在恢复默认配置后进行；通过 UI 调低阈值后的真实
  pressure 触发和模型切换/overflow 实机路径仍未验证，跨 engine 实时读取由新集成
  测试证明。证据见 HANDOFF §5；截图 `.preview/shot-0.5.0-reshape-controls.png`、
  `shot-0.5.0-turn10-auto-compact.png`，trace `.preview/reshape-trace-ui-0.5.0.ndjson`。
- **0.6.0 控制页与操作稳定性复验（2026-12-18 晚）**：只在隔离 preview 更新，最终
  `npm test` 85/85、typecheck 通过。1085×887 的真实页面里四字段为两列（约
  330px+330px），保存按钮底边在首屏内（y≈836），概览/单位/未保存徽标/恢复推荐值
  与动作反馈都可见。真实浏览器走通：阈值改 62.5 保存、刷新保持、恢复推荐值后用
  真实 `Ctrl+S` 保存回默认且 profile 的 reshape override 精确消失；非法
  `12.5` 被拦并聚焦首个错误字段；保存/切换在途时 `aria-busy`、控件仍可聚焦且重复
  点击不写第二次；脏页刷新触发原生 `beforeunload` 确认。随后在恢复默认的无工具短轮
  turn 13 自动压缩：657ms、4 节点/174 token、surface 15684→15657、structured/1，
  第二 engine `claimed_by_other_engine`/0ms；旧 1817 行 8702420 bytes 是新快照的
  精确字节前缀。证据见 HANDOFF §5，截图 `.preview/ux-0.6.0-controls.png`、
  `ux-0.6.0-defaults-staged.png`、`shot-0.6.0-turn13-auto-compact.png`，trace
  `.preview/reshape-trace-ui-0.6.0.ndjson`。0.6.0 只改客户端，不改变前段列出的
  真实边界。
- **0.6.1 插件入口纠正（2026-12-18 深夜）**：只读对照真实桌面 DSH 0.3.0-rc.4 的
  Cordis 槽位和已安装 bundle：`plugins.tab` 是「已安装」之后的发现/目录页标签
  （桌面端的 `dshmarket` 用它做市场）；`dsh-context` 用 `plugins.bundle.config`
  （key 为包名）在自己的已安装插件页提供配置，`billion-context` 用
  `settings.section` + `plugins.bundle.config`。本插件移除误用的 `plugins.tab`，
  注册由4项降为3项，并扩写中英 `meta.description` 指明新位置。隔离 preview 重装
  0.6.1 后：**插件 → 已安装插件 → 查看 重塑上下文** 行存在且不再出现「重塑上下文」
  标签；点击行打开标准插件页（显示版本 v0.6.1、包名与说明），完整控制页在该页内，
  默认概览为开启/开启/80%，且 `summary` 不另画一份。真实浏览器9阶段回归全部通过，
  其中新主入口及原有保存/刷新/离开提示/开关路径均通过；另实际打开 **设置 → 重塑
  上下文**，在设置对话框内看到同一控制页，对话输入栏的「自动检查点」开关仍在。
  日志 `.preview/entry-0.6.1-ux-verification.log`、JSON
  `.preview/qa-0.6.1/ux-0.6.1-verification.json`、入口截图
  `.preview/entry-0.6.1-installed-detail-top.png` 与
  `.preview/entry-0.6.1-control-via-installed-page.png`、设置截图
  `.preview/entry-0.6.1-settings-section.png`。真实 desktop/profile 仅只读参考，
  未安装或修改。
- **0.7.0 独立设置页与主侧栏入口（2026-12-19）**：只读复核真实桌面 DSH 0.3.0-rc.4
  的 `sidebar.panellist`/`main`：市场、自媒体工作台、上下文洞察、代码评审都是
  `sidebar.panellist` 的 id 指向 `main` 同 key 的面板，`dsh-context` 还以
  `label:()=>t('ov.title')` 让标题随 locale 变化。0.7.0 以相同契约新增 id/key
  `reshape-context`、order 30（在现有真实桌面顺序里位于代码评审之后、更多之前），
  label `重塑上下文`，并绘制 16px `currentColor` 两路径线性图标；移除
  `plugins.bundle.config`，描述页只保留文档。隔离 preview（1085×887）最终包：
  初始仅在对话页，无 `.dsh-reshape-page`；点击侧栏条目后中央主列 `ReshapeMainPanel`
  内仅有一份标题与完整控制页，`aria-current="page"`、父行激活、主列 `overflow:auto`
  且根节点位于 x320/top32/宽721。实际进入已安装插件页验证：仍列出 v0.7.0 与
  dsh-reshape-context，但设置面板/输入框/开关数量均为0，中英说明已指向新侧栏。
  真实浏览器12阶段全过（`UX_0_7_0_OK phases=12 relevantBrowserErrors=0 …`），
  含原非法草稿、62.5保存、真实刷新持久化、恢复推荐值、Ctrl+S、beforeunload、
  开关焦点/持久化；新增离开主面板再进入从共享快照重建（无陈旧保存提示），以及
  375×800模拟窄屏下容器查询实际单列、输入宽>250且无横向溢出，恢复桌面后仍两列。
  最终 `npm test` 86/86、typecheck与pack通过。证据
  `.preview/main-0.7.0-final-ux.log`、`.preview/qa-0.7.0/ux-0.7.0-verification.json`
  与同目录 `ux-0.7.0-{home-sidebar-entry,sidebar-entry,description-only,controls,narrow-single-column}.png`。
  另实际打开账号菜单→设置→重塑上下文：dialog 内显示完整页面（dialog 内根宽559，
  容器查询使其单列），关闭并reload回对话后输入栏 `role=switch`「自动检查点 开」
  仍为 `aria-checked=true`；截图 `.preview/main-0.7.0-settings-section.png`。
  真实 desktop/profile 仍仅只读参考，没有写入。
- **0.8.0 自适应预算、三档压缩与真实自动轮末（2026-12-19）**：最终新策略
  在隔离 preview 的 0.8.0 包上跑改造后的 13 阶段真实浏览器验收，全部通过：
  `UX_0_8_0_OK phases=13 relevantBrowserErrors=0`（另有工具既有的404被精确忽略，
  完整计数与浏览器错误列表见验证 JSON）。
  两个真实 `<select>` 明列两档/三档选项，默认 `auto/balanced`；草稿 `fixed/deep`
  保存后概览更新、patch 出现两个 volatile 值；再保存阈值并 reload 后两值仍在；
  恢复推荐值只填草稿并恢复两个新默认；非法数字仍保留旧验证、busy/焦点/未保存退出、
  开关、离开重入、375×800 单列/无溢出均通过。另在 600/601/800/1024 宽实测
  容器内单列/两列切换且无横向溢出。证据
  `.preview/main-0.8.0-final-ux.log`、`.preview/qa-0.8.0/ux-0.8.0-verification.json`
  与同目录 `ux-0.8.0-{controls,budget-compression-saved,narrow-single-column}.png`。
  随后在同一隔离 preview、还原本默认配置后发送了一轮约2500汉字的技术备忘请求
  （不调用工具），真实模型完成并被自动轮末成功压缩：trace
  `trigger:turn-stopping, outcome:compacted, turn:15, strategy:structured, attempts:1,
  elapsedMs:1164, shadowedNodes:3, startSeq:1860, endSeq:1864, shadowedTokens:1211,
  summaryBudgetMode:auto, compressionLevel:balanced, sourceTokensEstimated:2434,
  summaryTargetTokens:365, summaryEffectiveMaxTokens:3072, summaryConfiguredMaxTokens:8192`，
  `surfaceTokensBefore:17047`→`after:16051`。解码 session
  的 `compaction/summary` seq1868 记录 `maxTokens:3072, inputTokens:2511,
  outputTokens:250`，对比同会话此前旧版安装的 `maxTokens:8192` 可见自动策略真实进入了
  provider 请求。证据 `.preview/reshape-trace-ui-0.8.0-final.ndjson`、
  `.preview/session-0.8.0-final-after-turn15.jsonl`；另有一次更早的隔离自动轮
  记录保留在 `.preview/session-0.8.0-after-turn14.jsonl`。
  0.8.0 当时真实 provider 只实跑 `auto/balanced`；`fixed`、`light`、`deep` 的请求参数/
  提示差异由当时 101 项合成集成与客户端回归覆盖，未分别做线上成文质量比较。
  `desktop` profile 仍仅只读参考，没有写入。
- **0.9.0 真实 provider 预算/质量观察（2026-12-19，隔离 preview）**：同一份含具体
  事实、约束、决定、验证和阻塞的订单审计回放交接资料，分别在
  `auto/light`、`auto/balanced`、`auto/deep`、`fixed/balanced` 下成功完成轮末压缩。
  trace 的 source→软目标→实际上限/配置上限实际为：`2488→622→3072/8192`、
  `8829→1324→3072/8192`、`39448→768→8192/8192`、`5977→897→8192/8192`。
  最后一个 auto 实际生效 8192 是新增的真实弹性证据，不再只观察到 3072 地板；fixed
  精确发送配置值，但仍保留 balanced 软目标。最终成功调用的 provider output tokens
  分别 1426、1196、651、1430；按 22 个精确标识/短语的词面检查，覆盖为 22/22、
  22/22、16/22、22/22。deep 漏掉 `AuditEnvelopeV7`、封存 `seq<=4100`、
  `maxRetries=2`/退避、旧 snapshot、shadow 一周/5% 等特定项，并在摘要里明说部分
  硬约束“不重复展开”；这是接续保真风险，不足以声称 deep 适合高风险交接。
  3/4 次默认 JSON 校验首答失败后经一次内建修复成功；最终 usage 只属于修复后的成功
  调用，不是含首次失败的总成本。软目标也确实不是硬保证（四档最终输出/目标约
  2.29x、0.90x、0.85x、1.59x）。**限制**：每档仅 1 次、deepseek-flash 单模型、
  assistant 最终答复与推理不同使 source 不可配对、词面清单不等于语义等价或事实
  正确性，也未测多模型/置信区间；不能推出普遍档位排名。完整条件、原文 SHA256、
  原文/产物、清单、未计入的 ACK 探针和限制见
  `.preview/qa-0.9.0/benchmark-0.9.0.json` 与同目录 `summary-*.txt`。默认
  `auto/balanced` 在这一个小样本中保留了清单且最终调用 1196 tokens 未超过其 1324
  soft target；这是观察，不是普遍保证。

**0.10.0 真实验收（隔离 preview，受控 `fault-lab` provider wire）**：完整报告在
`.preview/qa-0.10.0-fault/real-fault-report.json`，七条主场景分别绑定 trace attempt、
provider 调用 seq、持久 session 与 UI 证据：

1. structured 与 fallback 均失败：真实轮末诊断 `failed/summary_failed`，六预算字段为
   auto/balanced、source2531 / target380 / effective3072 / configured8192；turn 仍完成，原消息保留。
2. 配置 1500 ms 的实际超时：`failed/timeout`，auto/balanced 等六字段完整，延迟请求被本次 signal 中止，持久
   `compaction/start` 后只有 error `compaction/end`，没有 summary 或 replacement。
3. 压缩请求已开始且 UI 显示“正在压缩”后 221 ms 点击真实 Stop：`failed/cancelled`，
   turn/end 为 `aborted/user`；更早、尚未开始摘要的取消只记 skipped，未计入。
4. 工具步骤后真实 driver 返回 `CONTEXT_WINDOW_EXCEEDED`：一次 structured 当前轮摘要
   后自动重试成功（第二 assistant 与 turn/end completed），后续轮末 checkpoint 也成功。
5. 默认压力比 0.8、120k 测试窗口保留 1024 输出和 65,536 headroom：真实 token meter
   量到 78,516 ≥ 53,440，摘要后 15,571 为 `belowThreshold:true`，继续第二步正常完成。
6. 真实模型菜单从 100k 路由改选 90k 目标，新轮上下文 48,525 ≥ 23,440；当前轮没有
   合法选区，driver 在发给新路由前以 `MODEL_SWITCH_COMPACTION_FAILED` 拒绝并保留会话。
   这是安全拒绝，不冒充成功切换或 provider 摘要失败。
7. 自动失败后，真实 `/compact` 又独立尝试 structured+fallback 并失败；自动与手动
   各留六字段与 error end，原 turn 仍可继续使用。

另在**冷拷的一次性隔离 home** 上把 `timeoutMs` 临时增至 60,000，用 30 秒延迟让真实
自动摘要在 `compaction/start` 已落盘时挂起，然后只硬杀经端口确认的隔离 listener。
重启打开旧会话后，DSH 追加 `turn/end interrupted` 与 `session/end-seed`，不补写假
`compaction/end`，也不重写旧消息；随后新轮成功完成并生成新的 structured checkpoint，
其 `shadowedSeqs=[38,39]` 只含新轮。这里验证的是稳定的 start-only 中间态，不是
summary/replace 后、end 前的精确写尾竞态；细节和限制见 `recovery-report.json`。

**仍然未验收 / 不支持**：外部真实 provider 故意故障、真实模型计费损失、真实 provider
上的四档质量排名、compaction 事务在同步 commit 窗口内的原子回滚或恰好一次计费、
与另一完整自动压缩插件的功能级互操作，以及真实 `desktop` profile 上的安装。DSH 同域
重复注册 compression service 会拒绝后一个；不同 isolate 域可各有实例，但不代表两个
活跃自动策略能安全共用会话。`auto:false` 仍是硬约束：DSH Basic 自带的自动救生
按全历史前缀选区，会重写旧 checkpoint；本插件自己的当前轮救生由 `autoSafety` 单独
控制。结构化输出失败时的纯文本回退是有意保留的兜底。

## 最短安装路径

需要本机已安装 DSH 0.3.0-rc.4，并在能使用 `dsh.cmd` 的 PowerShell 里运行：

```powershell
# 仓库根目录：构建、测试、打包
npm.cmd install
npm.cmd run typecheck
npm.cmd test
npm.cmd run pack
npm.cmd run verify             # typecheck + 干净构建测试 + pack + 发布包检查
```

产物是 `dist\dsh-reshape-context-0.14.0.tgz`。下面用一个**临时 `DSH_HOME`** 和一个
独立的 `rc-debug` profile 安装，不碰真实的 `desktop`：

```powershell
$repo = (Get-Location).Path
$env:DSH_HOME = Join-Path $env:TEMP 'dsh-reshape-debug-home'
New-Item -ItemType Directory -Force -Path $env:DSH_HOME | Out-Null

dsh.cmd --profile rc-debug --from-default-profile web --dump-config | Out-Null
dsh.cmd plugin --profile rc-debug add (Join-Path $repo 'dist\dsh-reshape-context-0.14.0.tgz')
dsh.cmd --profile rc-debug --dump-config |
  Select-String 'reshape-context-compaction|name: dsh-reshape-context|compaction-basic|preset-'
dsh.cmd --profile rc-debug --host 127.0.0.1 --port 0 --no-open
```

最后一条打印带一次性 token 的本地 GUI URL；用完停掉进程并清理临时 home。
`dsh plugin add` 会把包加入该 profile 的 `dsh.profile.bundles`（在 web-app 之后）。

**什么是“独立 profile”**：profile 是 `$DSH_HOME/profiles/<name>` 下的一套独立插件
组合（自己的 `package.json`、`node_modules`、bundles）。对话、凭据等状态属于整个
`DSH_HOME`，不是单个 profile。因此调试时同时设临时 `DSH_HOME` 和 `rc-debug`，才
不会打扰正在使用的 `desktop`。设置 `$env:DSH_HOME` 只影响当前 PowerShell。

**凭据**：临时 home 不会自动拥有可用模型路由。在启动 DSH 的同一个 shell 里设置
`$env:DEEPSEEK_API_KEY`（或先在新 profile 的模型设置里配置）；实测只复制凭据文件
仍然会报 `MISSING_CREDENTIAL`，而在启动后设置环境变量也可能不被看到。不要把密钥
写进仓库或日志。`headless` 默认模板没有 Web 的五个 preset 行，拿它测 preset 补丁
会出现找不到 preset 的警告；核对 Web 组合请用 `web` 模板。

**更新/卸载**：改代码后重新 `npm.cmd run pack`，在同一个临时 `DSH_HOME` 里先
`dsh.cmd plugin --profile rc-debug remove dsh-reshape-context`，再 `add` 新 tgz
（同版本号直接 add 可能显示 already installed）。升级 DSH 后先运行
`npm.cmd run generate:presets`，重新构建、测试、打包。真实 `desktop` 上若装了会
参与压缩的其它插件（例如 billion-context），不要直接叠加——本插件不提供功能级共存
支持。Cordis 同域双 provider 会因重复 service 拒绝后者；跨 isolate 的被动实例可以
各自存在，但不等于两个活跃自动压缩策略已安全互操作。

## 配置

全部字段可选；包内 `cordis.patch.yml` 和生成的 preset 覆盖给出推荐显式值。

| 字段 | 默认 | 说明 |
|---|---:|---|
| `mode` | `auto` | `auto` / `manual` / `preview`，volatile 且权威：自动运行、仅显式提交、严格 dry-run。旧配置无此字段时由 `enabled` 迁移，详见「交互入口」 |
| `enabled` | `true` | 旧版自动开关的兼容镜像：缺 `mode` 时 `true→auto`、`false→manual`；有 `mode` 时由模式派生，不再独立决定行为。新写入时同步维护；volatile |
| `autoSafety` | `true` | 是否启用当前轮压力、模型切换检查与 overflow 重试；不影响轮末路径（volatile，控制页有独立开关） |
| `pressureThresholdRatio` | `0.8` | 压力阈值占 `contextWindow` 的比例，schema 范围 `[0.01, 1]`；仍受 `contextWindow - reserved - 65536` 上限约束。volatile；控制页以 1–100% 输入并保存为比例 |
| `summaryBudgetMode` | `auto` | `auto`：按本轮原文估算在硬上限内决定实际 `maxTokens`；`fixed`：每次精确使用 `maxOutputTokens`。volatile，控制页下拉；默认 auto 的公式见开头 |
| `compressionLevel` | `balanced` | `light` / `balanced` / `deep`，只改变摘要提示的软目标比例与说明，不改变硬输出预算/schema。volatile，控制页下拉 |
| `maxOutputTokens` | `8192` | 摘要输出上限，范围 256–8192（volatile）。`fixed` 精确按此值发送；`auto` 只能低于或等于它，实际值为 `min(此值, max(3072, ceil(sourceTokens/4)))`。primary/修复/纯文本回退使用同一 plan，校验器仍限制检查点字段/条数 |
| `maxRepairAttempts` | `1` | 输出校验失败后的修复次数，当前最大为 1（volatile） |
| `timeoutMs` | `60000` | 一次摘要尝试（轮末、压力、模型切换、overflow、手动和预览）的总超时，范围 1000–600000（volatile） |
| `summarizationProvider` / `summarizationModel` | 继承会话路由 | 两者要么都设置，要么都留空；设置页暂不暴露 |
| `auto` | `false` | 必须是 `false`；设 `true` 会被配置层拒绝；设置页不暴露 |

`mode`、`enabled`、`autoSafety`、`pressureThresholdRatio`、`summaryBudgetMode`、`maxOutputTokens`、
`compressionLevel`、`maxRepairAttempts`、`timeoutMs` 在 schema 中声明为 `.volatile()`：从设置页保存后
实时生效，不重启插件。其余字段仍要改 profile 的 patch/config。

`sourceTokens` 只覆盖当前轮待压原文的非 system 消息。估算取 `tokenMeter.estimateMessage`
与该段 `JSON.stringify(content)` 字符数的一半中的较大值（整数上取整）；没有 meter 或
单条计量抛错时仍保留字符估算。这个值影响输出**上限**，不会改变选区、门槛或是否允许
压缩，也不是 provider 的计费 token 数。`light/balanced/deep` 的软目标比例分别为
`0.25/0.15/0.08`，参考上限 `2048/1536/768`；目标还会被原文 60% 与实际硬预算夹紧。
三个档位的硬 `maxTokens` 相同，避免更强压缩因降低硬预算而更容易被截断。

## 目录结构

```text
src/                         插件源码
  index.ts                   入口/导出
  engine.ts                  compaction provider、轮末钩子和手动入口
  safety.ts                  压力预算、模型切换 header 与预算错误
  config.ts                  配置 schema 与校验
  summary-policy.ts          自适应预算公式、三档压缩比例、提示软目标
  control.ts                 各引擎实例共享的实时控制快照视图
  inspector.ts               只读 reshapeContextInspector 投影：surface 与已提交 before/after 折叠
  recall.ts                  模型工具 reshape_recall：成功的遮罩原文索引/搜索/安全分页（只读）
  client.js                  Client：设置页 + 检查器对话框 + 主侧栏入口 + 设置分区（由 build 复制）
  selection.ts               当前轮选区与预检
  summarize.ts               摘要调用、修复、回退
  checkpoint/                TurnCheckpointV1 schema/提示词/渲染
  diagnostics.ts             诊断日志（可选 trace 文件）
  abort.ts                   单次尝试超时
  vendor/dsh-compaction-basic/ 适配自 DSH 0.3.0-rc.4 的事务代码
tests/                       单元/集成测试（不进发布包）
presets/                     生成物：五个内置 preset 的 provider 覆盖补丁
scripts/generate-preset-patches.mjs  升级 DSH 后重生成 presets
scripts/copy-client.mjs              构建时把 src/client.js 复制到 lib/client.js
scripts/verify-release.mjs           检查版本、client 一致性、零字节残留、tgz 条目
.github/workflows/ci.yml             Node 24 CI：npm ci 后运行同一 npm run verify
locale/ icon.svg             插件展示信息
cordis.patch.yml             宿主层补丁
DESIGN.md                    设计取舍、DSH 调研依据与开发计划
HANDOFF.md                   新对话继续开发先读的交接
dist/ lib/                   打包/构建产物（gitignore）
```

`presets/*.patch.yml` 是生成物，不要手改。`src/vendor/` 必须保留，原因见
[HANDOFF.md](./HANDOFF.md)。

## 开发与验证

```powershell
npm.cmd run typecheck
npm.cmd test                    # 构建 + 跑 tests/*.test.*（合成 Session/假 meter/测试 LLM）
npm.cmd run generate:presets    # 升级 DSH 后重生成 preset 补丁
npm.cmd run pack                # 先删 lib 再构建，输出 dist/dsh-reshape-context-0.14.0.tgz
npm.cmd run verify              # typecheck + 全量测试 + pack + 发布包检查
```

诊断：启动 DSH 前设 `$env:DSH_RESHAPE_TRACE_FILE = "$env:TEMP\reshape-trace.ndjson"`，
插件会把 `engine-constructed`（含 `autoSafety`、`pressureThresholdRatio`、`maxOutputTokens`、
`summaryBudgetMode`、`compressionLevel`）和
`attempt`（含 trigger、outcome/reason、seq、耗时，以及救生的 `thresholdTokens`、
`totalTokensBefore/After`、`belowThreshold`）。成功摘要另有 `strategy`、`attempts`
以及 `initialIssues`、`finalIssues`、`rawOutputChars`：分别是首次输出的校验问题数、
接受结果的校验问题数和接受原始输出的字符数，只记计数/长度，不写摘要原文。
成功摘要由 observation 展平六个预算
字段；失败/取消路径在 plan 已选定、路由成功且首次 provider 调用前通知过之后，也由
本次尝试的 signal 找回最后实际选用的 plan（primary→fallback 时取最后一次）。这些
条件是 `summaryBudgetMode`、`compressionLevel`、`sourceTokensEstimated`、
`summaryTargetTokens`、`summaryEffectiveMaxTokens`、`summaryConfiguredMaxTokens`。
尚未选定 plan 或路由前就失败的记录不带预算字段；字段表示“已选定的调用计划”，不是
provider 已收到请求的证明（路由成功后才会通知）。这是开发诊断，不是模型可见历史，
不改变摘要文本；DSH 默认日志级别可能看不到 info 日志。

当前 DSH 为 0.3.0-rc.4；升级后必须重新生成 `presets/` 并重新打包。整个插件只有
几个入口文件：先读 [HANDOFF.md](./HANDOFF.md)，再按需要读 [DESIGN.md](./DESIGN.md)。
