# 历史快照：reshape-context 开发交接（截至 0.15.0）

> 本文件是重构文档前的原文快照，仅供追溯；文内路径、版本与“下一步”是当时状态。
> 当前入口请回到根目录 [README.md](../../README.md)、[HANDOFF.md](../../HANDOFF.md) 与
> [docs/README.md](../README.md)。

> 更新时间：2026-12-19。新对话先读这一页，再按需读 [README.md](./README.md) 和
> [DESIGN.md](./DESIGN.md)。本次整理删掉了开发期的研究日志、探针和另外四份重复文档；
> 关键事实和待办已经收进本文件，不需要找回它们。

## 1. 一句话现状

`dsh-reshape-context` **0.15.0 是摘要事务可见诊断与中断前缀加固版，不是完整 v1**。
它在 0.14.0 的只读原文召回、三模式、预览 dry-run 和只读上下文检查器之上，把“摘要
为什么失败、耗时/用量多少、是否真正结束”做成会话检查器里可持久重放的只读卡片。
- `reshapeContextInspector` 的 `stateVersion` 从 1 升为 **2**，新增 `lastAttempt`。
  由已经持久化的 `compaction/start → summary → replace → end` 折叠，不新增会话事件、
  字段或任何配置；不改变摘要提示/预算、schema、现有 current-turn 选区或事务协议。
  `lastAttempt` 含状态（running/succeeded/failed/interrupted）、触发方式、起止 seq/时间、
  elapsed、安全原因枚举及可选 timeout 毫秒数、provider/model、摘要字符数、遮罩
  节点/token、maxTokens、数值 usage 和 replacementSeq；缺值明确为 null。
- `classifyAttemptError` 只投影白名单分类（timeout/cancelled/summary_truncated/
  summary_not_smaller/changed/busy/checkpoint_invalid/summary_failed/failed）。
  **原始 provider 错误、错误正文里的敏感值、rawOutput、reasoning、摘要正文和任意
  usage 扩展字段都不进入 projection 或浏览器 payload**；完整日志仍留宿主会话记录。
- 检查器新增中英文“最近一次摘要尝试”卡及空态：成功显示路由、摘要字数、遮罩量、
  elapsed、数值 usage；失败显示安全原因（超时另显示解析出的 provider idle timeout）。
  运行中/中断会区分是否已写 replace：替换前中断说明原上下文保留；替换后中断明确
  检查点已进入 surface、缺正常收尾，不能当作干净提交。它不会伪造 `compaction/end`、
  自动回滚、写 session、改 DSH Session 协议或修宿主 JSONL torn-tail 解析；只对
  projection 收到的已读事件确定性折叠，并让旧 running 不再永远显示进行中。
- 源码测试 **144 项**通过（0.14.0 的138项 + 4项投影诊断/中断前缀 + 2项客户端诊断卡）；
  构建、发布包和隔离 preview 真实验收记录见 §5。真实 desktop 全程未访问。

以下为 **0.14.0（模型可控的只读原文召回版）历史现状**，其能力全部保留：它在
0.13.0 的三模式、预览 dry-run 和只读上下文检查器之上，补上“摘要丢掉精确细节后找回
原文”。当时源码测试 **138 项**通过（在 127 项上新增 11 项召回回归），最终运行时/文档包
的构建和安装记录见 §5。
- 新增 `src/recall.ts` 与模型工具 `reshape_recall`。primary engine 在共享 control 的
  构造分支用 `ctx.get('tools')?.register(createRecallTool())` 注册一次，follower 不
  重复注册；无可选 tools 服务的轻量测试宿主仍可构造。`@deepseek-ai/dsh-tools`
  `0.3.0-rc.4` 仅加入可选 peer/dev 元数据，实际隔离安装实测工具可加载/可调用。
- 只召回成功事务实际遮罩的原文：`compaction/summary` 后**紧邻**
  `category:checkpoint` 的 `surfaceOp.replace`，其 `shadowedSeqs` 才进入集合；去掉
  当前 active、缺失、system/checkpoint/other 以及无可见文本的节点。检查器新增
  `fullInspectorVisibleText(event)` 取消展示截断，取存储消息的完整可见呈现文本
  （true user 原文逐字一致）；hidden reasoning 只计数不返回，provider rawOutput、
  失败摘要、旧 checkpoint 正文、预览候选、命令日志不在范围。
- 三种用法：索引 `{}`（最多20条短摘录+total/hasMore）、字面量忽略大小写搜索
  `{query}`（最长200字符、totalMatches、前5条独立摘录）、精确读取
  `{seq,offset}`（从结果取 seq，每次最多4000 UTF-16 字符、按 nextOffset 翻页）。
  输出 typed strict oneOf `index/search/read/not_found`，有界且明确 not_found/非法参数
  失败；不猜 seq，不自动注入，不提供范围 dump。
- 工具只读 `agent.session.readEvents()` 与 `surface.nodes`，await 前后检查取消，不写
  session/config/projection、不调用模型。**但 DSH 正常追加本条 `tool/call` 和
  `tool/result` 到当前新轮，返回原文会作为普通工具消息进入后续请求并占 tokens**；
  只读不等于零日志或零上下文成本。它不改 surface、不恢复旧节点、不合并/回滚旧
  checkpoint。真实隔离 preview 的 DeepSeek Flash 已按提示真实调用三次并取回原文，
  详见 §5 的 0.14.0 小节。

0.14.0 保留的 0.13.0 历史现状：0.13.0 是显式自动/手动/仅预览模式与只读上下文
检查器版。它在 0.12.0 的摘要语义卫生/修复诊断之上回答两个问题：何时允许压缩，
以及压缩前后到底给用户看了什么。
- 新增 volatile 权威配置 `mode: auto | manual | preview`（默认 auto），保留旧
  `enabled` 迁移/镜像；control 快照暴露 mode 并派生 enabled，还共享显式摘要
  `summarizationProvider/summarizationModel`（修掉真实 `/compact` 在 follower 丢路由）。
  `auto` 保留轮末与
  autoSafety 救生；`manual`/`preview` 不自动调用 LLM。手动由检查器或 `/compact`
  在原 `compactNow` 事务显式提交；预览另走 `previewNow` 只读路径并拒绝提交。
- `previewSurfaceRegion` 复用真实选区、预算/路由、结构化校验/一次修复/文本 fallback、
  framed shrink 检查，但绝不 append/commit/flush/replace/recover；只返回候选文本。
  主 engine 注册一次 `/reshape-preview`；候选只存组件内存，不写 projection/localStorage，
  不能直接应用，切手动后重新生成/提交。**但真实 gateway 会追加普通 `command/run` 与
  `command/done`，其 data.text 保存完整候选文本**；它们是 DSH 命令日志，无 `surfaceOp`、
  不改模型上下文也不进 inspector projection。不是“零会话写入”；刷新后 UI 候选消失。
- 新增只读投影 `reshapeContextInspector`（summary:false，stateVersion 1），折叠
  committed 事件为当前 surface、最近一次成功替换的 before/after、遮罩 token、
  provider/model、totalCompactions、pending 元数据。节点类别/seq/chars/text 摘录；
  节点上限 6000、summary/checkpoint 上限16000 并明确标记截断；不复制 reasoning 内容
  （只计数）、rawOutput、provider 原始响应或 secret；不提供原文回滚。
- 设置页新增三模式单选和脏草稿保护；输入栏旧二元开关改为会话检查器对话框：
  模式、手动应用/预览操作、错误/拒绝/忙反馈、预览对照、已应用对照与当前 surface。
  真实模式控制、预览与提交动作都经共享 config form/官方 `remote.commands`；不重写
  客户端 fold，不新增事件类型或持久化格式。
- 0.13.0 当时源码测试 **127 项**通过（新增模式迁移、预览只读/失败、command 单注册、inspector
  折叠/截断/隐私和客户端三模式/对照/并发状态回归）。0.13.0 时隔离 preview 的真实验收、
  包哈希和证据目录见 §5 的 0.13.0 小节；实际 desktop 未触碰。

0.12.0 保留的历史：摘要提示从伪 user 改成末尾 system，schema 校验/预算/事务不变；
修复诊断计数与真实 Strata/Qwen 两轮 `structured, attempts:1` 小样本在 §5 的 0.12.0
小节。它不是本版的重新验收，0.13.0 的预览/手动/自动路径要另行实证。

0.11.0 是简化控制页操作版：以下是仍然有效的历史现状说明。
日常用户只需看「日常使用」：两个开关和一个「摘要保留程度」下拉均点选即保存；
其余预算、超时、修复次数、阈值五个字段收进默认折叠的「高级参数（可选）」，
保留草稿/保存/Ctrl+S/校验/拒绝重试。改过高级值或关闭开关后，「恢复推荐设置并保存」
一次原子写入恢复六个推荐参数并开启自动压缩与救生；不必再先填草稿、再保存。
高级草稿未保存时快速下拉拒绝覆盖并说明先保存/放弃；`src/client.js` 是0.11.0唯一
产品代码改动，引擎/schema/摘要请求/事务/持久化和安全不变量不变。测试 **108 项**。
0.10.0的故障证据仍有效（最终0.11.0会再跑真实浏览器验收，见§5）。
0.8.0 的自适应摘要预算与三档压缩程度全部保留：两个 volatile 枚举由 Host 共享快照
实时给所有 preset engine：
`summaryBudgetMode`（默认 `auto`，可 `fixed`）与 `compressionLevel`（默认 `balanced`，
可 `light` / `deep`）。auto 的实际调用上限为
`min(configuredMaxOutputTokens, max(3072, ceil(sourceTokens/4)))`，最高8192；
fixed 每次精确用配置的 `maxOutputTokens`。source 只估本轮非 system 原文，取
`tokenMeter.estimateMessage` 与序列化字符数/2 的较大值，防止固定4字符启发式低估CJK。
三档只改摘要提示的软目标（原文约25%/15%/8%，参考上限2048/1536/768，并受原文60%和
硬预算夹紧），不降低硬预算、不改 `auto:false`、选区、旧checkpoint或事务；实际模型
长度不会保证精确达标。结构化首次/修复/纯文本回退共用同一plan；成功trace记录模式、
档位、source/target/effective/configured。0.11.0前控制页直接展示两个下拉+四个数值；
现在常用控件置顶、其余渐进披露，概览仍读已保存方式与档位；共享快照、busy/焦点/
校验/恢复推荐值/离开保护全保留。
0.9.0 起新增只读 `SummaryBudgetObserver`（冻结 plan、sync/async 异常都丢弃）与按本次
尝试 signal 的 WeakMap：路由成功且首次 provider 调用前通知，失败/取消/超时/手动包装
错误也写同一六字段，路由前失败不写；错误类型、摘要请求/文本、预算公式、选区和事务
不变。当时 `npm test` **106/106**、typecheck、`npm run verify`（干净构建+测试+pack+发布
包检查）通过；`.preview/qa-0.9.0/` 保存旧版真实浏览器复验与4档真实 provider 小样本
报告。该小样本只作观察：每档仅1次且 source 不配对，不能宣称普遍排名。

**0.10.0 不改变当时运行时代码/公式/事务，补做隔离 preview 实机故障与边界验收**：
`fault-lab` 是只装进隔离 preview 的本地脚本化 LLM adapter，但其外层 Web composer、
模型菜单、Stop、`/compact`、DSH agent loop、token meter、重试、事务与持久化全是真实。
七条主场景及持久 session 证据分别在 `.preview/qa-0.10.0-fault/real-fault-report.json`：
自动 structured+fallback 失败六字段、1500ms 真超时、压缩中真实 Stop 取消、工具轮后
overflow 单次重试成功、默认 0.8 自然跨阈值后降到阈值下、真实模型菜单的小窗口切换被
安全拒绝、自动失败后真实 `/compact` 再次失败。另在冷拷临时 home 中于自动摘要 start
已落盘时硬杀隔离 listener，重启后 DSH 补 interrupted 与 seed，旧原文未改，新轮再次
成功 structured 压缩，见 `recovery-report.json`。provider 故障/usage/上下文窗口是
脚本化测试输入，**不是生产 provider 或真实模型计费失败**。实际 desktop 未写入。
完整 0.10.0 记录、仍不支持的边界、最终包哈希见§5 的0.10.0小节和
`.preview/main-0.10.0-delivery.json`。

0.7.0 保留：左侧栏 **重塑上下文** → `main` 独立设置页（`reshape-context`/order30，
16px currentColor 图标），描述页纯文档，无 `plugins.bundle.config`/`plugins.tab`；
设置分区与对话开关保留；主列自管滚动/960px阅读宽度，容器查询≤600px单列。

0.6.0 仍是控制页交互基础：它只改
Client、测试和文档，引擎触发/选区/摘要/事务、配置 schema/volatile 共享、`auto:false`、
Host configForms 写入与持久化形状都不变。完整控制页新增当前生效概览、带单位的两列
响应式参数、未保存徽标、仅填草稿的「恢复推荐值」、`Ctrl/⌘+S`、首个错误字段聚焦、
忙碌期 `aria-disabled`/`aria-busy` + 同步操作锁 + 原生焦点保留、卸载后异步状态保护和
带脏草稿的 `beforeunload` 确认；保存反馈/未保存徽标收进首屏动作区。`npm test` 85/85。
真实 preview 控制页验收与恢复默认后的 turn 13 自动压缩见 §5（657ms、4 节点/174
token、structured/1；旧会话字节精确前缀）。

0.5.0 留下的自动救生独立开关与压力阈值仍完整有效：`autoSafety` 与
`pressureThresholdRatio` 是共享实时快照中的 volatile 字段（阈值 UI 为1–100%，
默认80，schema 存 `[0.01,1]` 比例）；真实 preview 已实际切换、保存、刷新保持并恢复
默认。它也保留 0.4.2 的轮末失败去重、0.4.1 的真实长轮修复与 0.3.0 的当前轮压力/
模型切换/overflow 保护。

它在
0.3.0 的轮末当前轮 checkpoint、P2 压力/模型切换保护和 overflow 最多一次重试上，
新增了对话输入栏的 `自动检查点` 实时开关与左上角「插件」页的 `重塑上下文` 标签；
后者是0.6.1确认的入口误用，已撤销。0.4.1 则来自第一次用网页版 DSH 真写 P11 的 89-step /
163605-token 轮次：0.4.0 的摘要两次都因推理占用输出上限而被 `MAX_TOKENS` 截断。
现在摘要 primary/repair/fallback 都取路由声明的最低推理档，随包默认输出预算改为
8192；同一真实轮次已用 `/compact` 重压成功。0.3.0 的核心保证仍在：只在当前轮选区的 `agent/pre-step`
压力/模型切换保护，以及 `agent/request-error` 上下文溢出的最多一次重试；摘要
超时/取消后不会再提交 replacement。0.4.2 进一步把 `turn-stopping` 的同一 payload
交给首个 engine 认领：0.4.0 的真实失败 trace 里，宿主与 preset 两个实例在同一事件
各失败一次（每次 structured + fallback，共两轮昂贵调用）；现在第二个实例直接记
`skipped/claimed_by_other_engine`，不再读选区或调 LLM。认领只绑定本次事件对象，
失败/取消不会封杀该 agent/turn 的后续新事件。宿主层与 preset 层的多个 engine
也共享 overflow 预算并认领同一事件，避免一次事件被尝试两遍。

真实模型在隔离 Web preset 的可见 GUI 会话里早先通过了 6 个 completed turn：前 4 轮是
轮末验收（含多步工具轮、仅凭旧 checkpoint 回忆、服务重启后继续），turn 5、6 是
临时低阈值下的真实 `read` 工具轮压力验收；turn 6 用的是 review 修复后的包。旧轮
checkpoint 逐字节不变。0.4.1 先用 P11 真实轮验证了手动重压和上下文下降；第二条
P11 消息曾被账号 402 `ACCOUNT_QUOTA` 拒绝（保留为历史证据）。之后同一会话改用
`deepseek-official/deepseek-flash`，并把工作拆成三个真实短轮，0.4.1 的自动
`turn-stopping` 连续 3 次成功、旧 checkpoint 逐字节不变（详见 §5）。0.4.2
在隔离 preview 重装后，又在 P11「开发库」可见 UI 接入的 turn 7 自动成功：
15431ms、json_repair/2 次尝试，第二 engine 是新的 0ms `claimed_by_other_engine`。
真实摘要失败下不重复调用由真实 Cordis 双 engine 回归直接覆盖；0.4.2 当时未故意制造
失败。此后 0.10.0 已在隔离 preview 实跑 overflow 重试、模型菜单的小窗口切换拒绝、
默认阈值自然跨阈值、失败/超时/Stop、手动失败及 start-only 硬杀恢复。与其它完整压缩
插件的功能级共存和真实 `desktop` 安装仍未验收。当前真实 `desktop` profile
**没有安装**它。

用户要解决的场景：用 DSH 写程序，每个正常轮次结束后只压本轮新增内容，旧
checkpoint 不动。改设计时不要再提“全量滚动压实”。

## 2. 工作区与最重要的文件

工作区：`<local path removed>`（不是 DSH
安装目录）。

```text
src/index.ts                    插件导出 + Config
src/engine.ts                   BasicCompactionEngine 子类，turn-stopping 入口
src/config.ts                   配置 schema；enabled、timeout、auto 等
src/control.ts                  跨 preset 共享的 reshapeContextControl 实时快照视图
src/inspector.ts                只读 reshapeContextInspector 投影：surface/lastCompaction 折叠
src/recall.ts                   reshape_recall 工具：成功遮罩原文索引/搜索/有界分页与严格 schema
src/summary-policy.ts           自适应预算公式、三档比例与提示指导的单一来源
src/client.js                   Client 模块（主侧栏入口 + 独立主列设置页 + 设置分区 + 对话开关，手写 JS）
src/selection.ts                当前轮选区、合法性与已检查点判断
src/summarize.ts                结构化摘要、修复、纯文本回退、路由选择
src/checkpoint/                 TurnCheckpointV1 schema/instructions/render
src/diagnostics.ts              日志与 DSH_RESHAPE_TRACE_FILE
src/abort.ts                    单次尝试超时
src/safety.ts                   压力预算、阈值、切换 header、PressureBudgetError
src/vendor/dsh-compaction-basic/  从 DSH 0.3.0-rc.4 适配的 region/summarizer
tests/                          checkpoint/selection/summarize/engine/preset/recall 测试；summary-policy 策略边界
presets/*.patch.yml             5 个内置 preset 的覆盖（生成物，不要手改）
scripts/generate-preset-patches.mjs  从安装版 DSH 的 web-app preset 快照生成补丁
scripts/copy-client.mjs         构建时把 src/client.js 复制到 lib/client.js
README.md                       使用者：安装、配置、边界
DESIGN.md                       设计取舍、DSH 依据、P0–P3 计划
```

`src/vendor/` **不能删**：DSH 没把 `compactSurfaceRegion`、`buildSummarizationInput`、
`frameSummary` 等内部函数从包入口导出，插件复制安装版 `dsh-compaction-basic` 的
`region.ts`/`summarizer.ts` 并改成本地 import 后使用。升级 DSH 要重新核对/快照这两个
文件，不要假设新版仍兼容。

## 3. 已实现的关键决定（改代码前必读）

1. **轮末触发点**：`agent/turn-stopping`，载荷 `{ agent, turn, signal }`。在最终
   `step/end` 之后、`turn/end` 之前 awaited。不要改用 `session turn/end`（不是可
   await 的插件钩子）。0.3.0 另外用 `agent/pre-step` 做请求前压力/模型切换保护，
   它只负责在 step 开始前救生，不是轮末入口。
2. **只选当前轮**：从 DSH 初始 system head 之后开始，到当前 surface 尾部。不要用
   `selectCompactableRange` 做这个选区——它是全历史前缀选择器，会先选旧 checkpoint。
   本插件在 `selection.ts` 自己算。
3. **surface 不按 seq 递增**：真实 DSH 的初始 system message 在 `turn/start` 之后才
   追加；续跑时 DSH 用**更新的 seq** `replace` surface 的 node 0（system head）。
   所以“跳过 system head”要按 **surface 位置**，不能 `filter(seq > turnStartSeq)`；
   必须在遇到首个 `<= boundary` 的尾部节点时停下（`currentTurnStartIndex` 已处理）。
   代表性 surface：`[31, 23, 42]`，是 system head + 第一轮 checkpoint + 第二轮
   checkpoint。`shadowedSeqs` 才是权威选区集合；`shadowedRange` 只是位置，不是连续 seq。
4. **提交走 DSH 事务**：继承 Basic 的 `compactRegion(start,end,agent,signal?)`，内部调用
   `compactSurfaceRegion`，写 `compaction/start`、`compaction/summary`、带
   `surfaceOp.replace` 的 user/message、`compaction/end`。不要自己 append surfaceOp
   或新事件类型。`compactNow` 已改写成只选最近轮，已收紧时返回空。
5. **`auto:false` 是硬约束**：配置层拒绝 `auto:true`。Basic 的自动 pressure/overflow
   会用全历史前缀选区并再次覆盖旧 checkpoint；本版本的 `ReshapeContextEngine` 也覆盖了
   自动轮末 `.summarize()`，不是用 Basic 的自动救生。P2 必须自己实现“只压当前轮”的
   pressure/overflow，否则长轮次有撑爆风险。
6. **摘要器只看到 system head + 本轮选区**：`buildSummarizationInput` 不包含旧
   checkpoint。`TurnCheckpointV1` 是本轮增量的目标/决定/验证/未决/下一步；不要把
   “合并旧状态”写进提示词。跨轮背景由下一轮主模型自己读之前留下的 checkpoint。
7. **幂等**：同一 turn 再次触发 `turn-stopping` 时，范围若已是 compacted checkpoint
   就跳过并记录 `already_compacted`；`compactNow` 对已收紧范围返回 null。
8. **回退**：结构化 JSON 校验失败最多修一次；仍失败回退纯文本摘要，日志标
   `text_fallback`。0.4.1 起回退走自己的 `createTextFallbackOutcome`（兼容导出
   `createTextFallbackSummary` 返回 `.result`；引擎使用 outcome 以同时保存 observation），
   复用 vendored Basic 的指令与同一 `callOnce`，不再调用 `super.summarize`；因此也共享
   当前路由、同一预算 plan 和最低推理档。`summarize.ts` 自己用 `ctx.llm.stream` + `BlockAssembler`，路由优先
   显式配置 → 最后一个 assistant message 的 source → session.requestHeader →
   agent.options；`purpose: 'compaction'`（需要
   `import type {} from '@deepseek-ai/dsh-compaction-basic'` 才有这个类型增强）。
9. **配置**：`enabled=true`、`autoSafety=true`、`pressureThresholdRatio=0.8`、
   `summaryBudgetMode=auto`、`maxOutputTokens=8192`、`compressionLevel=balanced`、
   `maxRepairAttempts=1`、`timeoutMs=60000`、摘要 provider/model 可成对覆盖、`auto=false`。
   前八个字段在 schema 中声明为 `.volatile()`，可从设置页实时编辑；provider/model 和
   `auto` 仍只通过 profile patch/config 修改。0.8.0 的 host 与5个preset补丁都显式写两个
   新默认，生成器也已更新。`pressureThresholdRatio` schema 限制 `[0.01,1]`，客户端
   以1–100%显示和验证，提交时除以100；不把百分数直接写回 ratio 字段。
10. **实时配置与控制页（0.2.0）**：设置页走 DSH 官方 `configForms`，namespace 是
    宿主层 entry id `reshape-context-compaction`。五个 preset 里的同名 entry 不会进入
    `configEditor.entries()`；同时**不要**再加第二个宿主插件行来托管控制——client-modules
    会把同包的多个 active Loader source 当冲突。root 引擎在构造时（若当前 context 还
    没有该 service）`ctx.provide('reshapeContextControl', { snapshot })`，快照直接读
    自己那份 volatile config；其他 preset 层引擎的 `ctx.isolate(['compaction'])` 仍能
    看到非隔离的 service，在 `currentConfig()` 中用它覆盖自己静态的 preset 值。
11. **enabled 实时切换不能只在构造时判断**：engine 现在总是注册 `agent/turn-stopping`
    listener；每个 turn 读 `currentConfig()`，若 `enabled=false` 就记录
    `reason: 'disabled'` 并直接返回，不调用 LLM。`summarize()` 的
    `createStructuredSummary` 也改读 `currentConfig()`，所以预算/修复次数/超时实时
    生效；`compactNow` 仍不受 enabled 影响。0.4.1 的纯文本回退也读
    `currentConfig()`，原先 Basic `super.summarize` 沿用构造时旧预算的小限制已移除。
12. **Client 模块约定**：`package.json` 的 `dsh.client.platform='web'` + 四个 inject
    （locale、ui-settings、ui-settings-general、ui-plugin-manager）与
    `exports["./client"]` 让 client-modules 把它当浏览器包；模块是手写 JS（不经过
    tsc），`npm run build` 末尾用 `scripts/copy-client.mjs` 复制到 `lib/client.js`。
    注册要包在 `ctx.configForms.whileServed(['reshape-context-compaction'], ...)` 里，
    再用 `ctx.slots.inject(...)` 等 slot 声明；slot 的 inject face 字段叫
    `reshapeForm`（避开插件详情页 owner 同名的 `form`），hooks key `reshapeConfig`
    生成组件 prop `useReshapeConfig`。所有文案走
    `ctx.locale.register('reshapeContext', { zh, en })` 的 `t()`；CSS 只能用 DSH Theme
    tokens（无字面颜色，icon 的 artwork 除外）。浅色主题下 brand 和 label 同色，
    switch thumb 开启时必须用 `--dsw-alias-bg-base`，否则和轨道同色（0.2.0 已修）。

13. **P2 的多 engine 共享状态（review 必修）**：真实 Web 同时有宿主层和 preset 层
    engine 监听同一 `agent/pre-step` / `agent/request-error`。`safetyOverflowRetries`、
   `safetyOverflowAgents`、两个 event-claim WeakSet 和压力预算告警 WeakMap 都是
   模块级，绝不放在实例字段里。pre-step 在 `enabled && autoSafety` 后先认领 payload；
   后续 engine 对同一事件只 `next()`，所以失败的压力尝试不会被第二个 engine 重做。
   普通 overflow 先检查共享的每 Agent 预算（最多 1 次）再 claim；预算耗尽的两层
   都会继续 waterfall。直接调用 `onPreStep`/`onRequestError` 的已有测试不传 event，
   不参与 claim。新增回归测试走真实 `ctx.waterfall` 并给 sibling engine 挂 spy。
14. **Step 前压力与模型切换**：用 `switchedHeader` 判新路由；阈值是
   `min(contextWindow * pressureThresholdRatio, contextWindow - reserved - 65536)`
   （默认 ratio 0.8，ratio 必须 `(0,1]`；整数容量/预留必须合法）。只在总 token
   达到阈值时压当前轮；普通压力失败/仍高只 warn 并 `next`，不阻断 step；模型切换
   仍不足则抛 `MODEL_SWITCH_COMPACTION_FAILED`。后者**不是持久回滚**：DSH 已把
   pending `model/selection` 落盘，本插件只在请求 header/被拒 step 保留旧路由，需
   重试或另选模型。`PressureBudgetError`（缺 capacity、非法 ratio 等）普通压力下
   只记 warn；每个 agent+target+trigger+消息用 skipped attempt
   `reason:'pressure_unavailable'` 和 trace 各记一次，成功后清掉，不会每 step 重复。
15. **Overflow**：只认 `CONTEXT_WINDOW_EXCEEDED_CODE`；一次成功 replacement 必须
   让 `replaceGeneration` 前进才返回 `{kind:'retry'}`。模块级共享预算和认领后，
   即使重试 step 又追加了节点、第二个 engine 仍在 waterfall 中，也不能再消费第二次
   重试。`assistant/message` 或 `agent/status idle` 清零共享计数（测试已直接/经
   waterfall 覆盖）。
16. **取消/超时必须真拒绝提交**：`summarize()` 在结构化摘要（及纯文本回退）成功
   `await` 返回后、写 observations 前再次检查 signal；vendor 的 `region.ts` 两处
   `if (owner===null)` 改成无条件 `signal?.throwIfAborted()`，防止忽略 signal 的
   流在 deadline/父 AbortSignal 之后返回仍进入 replace 事务。`AttemptRecord` 的
   timeout/cancelled 失败原因、普通压力超时仍继续 step、父取消向上抛，均有回归测试
   （用忽略 signal 的延迟流）。
17. **同一 turn 的合法再次收紧**：pressure 在工具 step 前提交本轮 checkpoint 后，
    轮末 `turn-stopping` 的范围会包含这个本轮新 checkpoint，并用新摘要替换本轮
    选区（真实 turn 6 的 `shadowedSeqs` 是 `[183,187,188,191]`，其中 183 就是本轮
    pressure 的 replacement）。这只重写本轮自己；任何以前轮次的 cp 都不在选区。
18. **0.4.0 的快捷入口**：`conversation.input.left`（order 10）注册独立
    `ConversationToggle`，只写共享 `configForms` 的 `enabled`；`plugins.tab`（id
    `reshape-context`、order 10、`label: () => t('navTitle')`）复用完整 `ReshapePage`。
    两者都放进现有 `whileServed(['reshape-context-compaction'])` 回调并在清理函数中
    dispose，不能散落注册成孤儿。开关不乐观改 `aria-checked`（请求期间保留已接受值，
    `aria-busy`/`aria-disabled`，用 ref 防同 tick 重入并在 await 后检查 mounted），
    原生 `disabled` 只用于只读/未就绪以免 busy 丢焦点；显示走 `aria-checked` 样式，
    不另造 `is-on` 类。紧凑轨道用官方 `--dsw-alias-border-l3` /
    `--dsw-alias-brand-primary` / `--dsw-alias-switch-thumb` /
    `--dsw-alias-label-primary-foreground`；整个组件自带 `<style>`（不能依赖设置页
    刚好挂载），`useId` 生成反馈 id。插件页 tab 自身会显示 label，宿主给的面包屑/页面
    回调不需要调用；`BundleConfigView` 只看 `view:'page'`，tab 必须用 `ReshapePage`。
    以上是0.4.0的历史实现；0.6.1已移除此 `plugins.tab` 注册，见第23条。
19. **0.4.1 摘要推理档与预算**：`resolveCallRoute()` 调
    `ctx.llm.resolveModelInfo(provider, model)`，取 `reasoning.efforts[0].id`（DSH
    约定 efforts 从低到高；preview 的 DeepSeek-V4.1-Flash 选择器列出 Low/High/Max）。
    该 effort 传给 primary、修复及 `createTextFallbackSummary` 的每次
    `ctx.llm.stream`；没有元数据/查询失败时不写 `reasoningEffort`，保持 adapter
    默认，不硬编码 `'low'`，也不吞调用方取消。旧摘要请求未指定 effort 且预算只有
    1600，而主请求是 High；长输入时思考可直接耗尽输出，`finish.kind === 'max-tokens'`
    被 fail-closed。现默认及 host/5 preset patch 均 8192（`maxOutputTokens` 仍可实时
    调低，校验器继续限制字段 ≤400、数组 ≤16）。8192 是每次上限、不是固定用量；
    P11 最终成功的那次 repair 实际 `outputTokens=1485`、`cacheReadTokens=136320`。
20. **0.4.2 同一 `turn-stopping` 失败去重**：DSH 的 `dispatch.serial` 对同一
    事件的每个 listener 传入同一 payload 对象；`ctx.on('agent/turn-stopping')`
    回调现把完整 payload 交给 `onTurnStopping(..., event?)`。在取消检查之后、第一次
    `await`/读选区之前，模块级 `WeakSet<object>` 认领该事件；之后的 engine 记
    `outcome:'skipped', reason:'claimed_by_other_engine', elapsedMs:0` 即返回，不
    调摘要。认领与旧的 `already_compacted` 不同：前者不再读 session；成功路径的
    第二 engine 也直接记 claimed。WeakSet 只按事件对象索引，事件结束可回收；新的
    payload 仍由首个 listener 正常尝试，失败不会永久封杀该 agent/turn。直接调用
    `onTurnStopping`（旧测试）无 event 时保留幂等 `already_compacted` 路径。
21. **0.5.0 的两个实时开关与百分比阈值**：`Config.autoSafety` 和
    `Config.pressureThresholdRatio` 加 `.volatile()`；`ReshapeContextConfig` 两字段
    类型改为 `VolatileValue`，`resolveConfig()`/`snapshotFromConfig()` 本来就走
    `readConfigValue()`，故无需新状态通道。engine 每次 `onPreStep`/`onRequestError`
    都调用 `currentConfig()`，宿主 control 快照动态读这两个引用，preset 实例用同一
    快照；真实生效不依赖 `engine-constructed` 时旧值。Client 的 `TOGGLE_SPECS`
    用 `data-reshape-setting` 区分两个开关，共用一个 live-region，但调用
    `form.set('enabled'|'autoSafety', next)` 是独立；共享 `busy` 防重入。字段验证
    区分 `kind:'integer'` 与 `kind:'percent'`（scale100，min1 max100，step any/
    inputMode decimal）；保存时仍只把相对 accepted 改变的字段作为一个 `form.mutate`
    事务。两个开关的文案/提示/成功反馈中英文键必须对称；对话输入栏开关仍只写
    `enabled` 总开关，不改 `autoSafety`。
22. **0.6.0 控制页交互不变式**：所有 React hook 在 early return 之前无条件调用。
    `operationRef` 在 await 前同步占用，保存/两开关共用一个操作锁并拒绝双击/并发，
    不能只依赖要等下一次 render 才更新的 `busy` state；`aliveRef` 由空依赖 effect
    的 cleanup 置 false，所有 await 后的 setState 先检查它。busy 时输入用
    `readOnly`、开关与按钮不用原生 `disabled`，统一 `aria-disabled`/`aria-busy`，
    避免已聚焦控件失焦。非法保存聚焦 `FIELD_SPECS` 首个错误的 input（通过 ref）；
    「恢复推荐值」只填草稿，若推荐值已经是 accepted 则回到 clean 并提示，不自动写。
    `Ctrl/⌘+S` 只在插件页 root 监听，writable 时拦截浏览器；未 dirty 或操作在途
    不重复写。字段/未保存徽标/反馈收在两行 footer 内，首屏能看到状态；`pageHeight`
    仍因下方「行为与边界」超过视口，不要再把保存按钮推到折叠线下。新增的行为回归在
    `tests/client-bundle.test.mjs`（85项总数），这是 fake React stub 单元测试；
    真实浏览器的 focus/beforeunload/真实 Host 保存证据见 §5 的0.6.0小节。
23. **插件入口必须按槽位语义分类（0.6.1）**：真实桌面 DSH 0.3.0-rc.4 的 Cordis
    Inspect 明确说明 `plugins.tab` 是「已安装」之后的目录/发现类页面标签。实际桌面
    已安装的 `dshmarket` 用它做市场页；`dsh-context` 用 `plugins.bundle.config`（key
    是包名 `dsh-context`）提供配置，`billion-context` 用 `settings.section` +
    `plugins.bundle.config`，都未为设置页增加 `plugins.tab`。本插件不是目录/市场，
    因此移除该注册，只保留：`plugins.bundle.config` key `dsh-reshape-context`
    （主入口，已安装插件页里 `view:'page'` 渲染 `ReshapePage`，summary 返回 null）、
    `settings.section`（设置里的快捷页）和 `conversation.input.left`（对话开关）。
    三个注册都在 `whileServed` 内并一起 dispose。回归锁定 injectedNames 恰为这三项且
    `registered.some(name==='plugins.tab') === false`。不要再为了「更好找」把它加回目录
    标签条；那会干扰插件发现/市场页面分类。`plugins.tab` 与 `settings.plugins.tab`
    也不是同一个槽位，后者在桌面 DSH 0.3.0-rc.4 不存在。
24. **独立设置页必须挂在主侧栏，不嵌在插件描述页（0.7.0）**：用户指出设置页与
    描述页应分开，入口应像真实桌面的插件市场/自媒体工作台/上下文洞察/代码评审。
    Cordis Inspect 的真实 `sidebar.panellist` occupant（order 0/1/5/10/20/20）与
    `main` 槽位说明：列表项 `id` 选择同 key 的中央面板；`dsh-context` 的源码确认为
    `register({name:'main',key:Nh,locale:i}, Component)` 与
    `register({name:'sidebar.panellist',id:Nh,order:20,label:()=>r('ov.title'),locale:i}, Icon)`。
    当前实现：`PANEL_ID='reshape-context'`；`main` key 同 PANEL_ID、locale NS、
    `inject:face`，组件 `ReshapeMainPanel` 的 `.dsh-reshape-main` 是 height100%、
    overflow:auto 的主列滚动容器（token 背景），内层 `.dsh-reshape-main-inner`
    max-width960/margin auto/padding32 40 56；其后就是唯一 `.dsh-reshape-page`。
    `sidebar.panellist` id同key、order30、locale NS、label `()=>t('navTitle')`、
    组件 `SidebarIcon(props)` 用 host 传入的 `props.size`（实测16；缺省20）画
    viewBox0 0 24 24 的两条 currentColor 路径（四上下文线+两向内箭头），aria-hidden，
    无背景块；host 按钮提供文字和可访问名称。**不要给 sidebar 注册加 inject/face**
    也不需要 `openPanel` 回调，选中/高亮与卸载由宿主管理；真实选中有
    `aria-current="page"`、父行 `panelEntryActive`。保留 `settings.section`
    id=`reshape-context` order25（inject:face）与 `conversation.input.left` 开关。
    总四项注册在同一 `whileServed` 内，cleanup 逐个 dispose（测试计数4）。
    移除 `plugins.bundle.config`、`BundleConfigView`、`BUNDLE_NAME`、`plugins.tab`：
    描述页现在只有版本/元数据/README/启停，不含任何 `.dsh-reshape-page` 或表单。
    不要把表单重新塞回 `plugins.bundle.config`，也不要再加插件的 catalog tab。
    `.dsh-reshape-page` 必须保留 `container-type:inline-size`（否则下面的
    `@container` 规则不生效）；表单当前在容器≤600px 单列，更宽两列。0.7.0 的
    375×800真实模拟验证grid单列、输入>250px、无横向溢出；真实桌面1085×887根宽721
    两列约333px+333px。`SidebarIcon` 的 currentColor 与主题alias兼容，未另加图标
    文件；`icon.svg`仍是插件列表的彩色包图标。0.7.0当时86项测试。
25. **自适应预算与三档压缩是软目标不是模型保证（0.8.0）**：
    `src/summary-policy.ts` 是单一决策来源。`planSummaryBudget(sourceTokens, config)`
    给出 `budgetMode/compressionLevel/configuredMaxOutputTokens/sourceTokens/
    effectiveMaxOutputTokens/targetTokens`。auto 硬上限
    `min(ceiling,max(3072,ceil(source/4)))`；fixed 精确等于 ceiling。用户 ceiling
    可以低于3072，auto 仍夹紧到 ceiling。`estimateSummarySourceTokens(ctx,input)`
    只遍历 `input.messages` 的非 system 项；总是计 `JSON.stringify(content).length`，
    同时尝试 meter.estimateMessage，最后返回 `max(ceil(sumMetered),ceil(chars/2))`。
    不要退回“用过期 session total”或只信官方4字符启发式：后者文档明确低估CJK；
    取较大值只是多留输出上限，不看原文之外内容，不会使选区/门槛改变。逐消息计量
    异常只少一份meter贡献，字符floor仍覆盖。这个数是估算，不是 billing token。
    三档profile：light ratio0.25/min120/max2048；balanced0.15/96/1536；
    deep0.08/64/768。`target=clamp(round(source*ratio),min,max)` 后还要
    `min(target,max(1,floor(source*0.6)),effective)`，避免要求小原文扩写且不超硬预算。
    **档位只生成提示指导，不降低 hard maxTokens**（更狠压缩却更少上限会增MAX_TOKENS
    截断风险）；guidance 明确目标只软指引、原字段/schema/证据/数量硬上限仍有效，
    不加JSON字段不静默截断。原`createStructuredSummary`首次与repair共用plan；
    repair仍只修JSON不重新邀请扩写；`createTextFallbackOutcome`也有自己的plan与
    observation。`engine.ts`成功trace经`observationTrace`展平 mode/level/source/
    target/effective/configured；fallback的observation也进trace。0.8.0当时失败路径
    未统一记这些字段；0.9.0已通过下一条的只在诊断观察者补上。UI `FIELD_SPECS`顺序是
    summaryBudgetMode,maxOutputTokens,compressionLevel,timeoutMs,maxRepairAttempts,
    pressureThresholdRatio；两个choice是真实select，`validateDraft`非法enum用
    invalidChoice；busy时select保持原生disabled=false、aria-disabled、保存时aria-busy，
    onField操作锁拒写；概览读accepted非draft。0.8.0当时101项测试。
26. **预算诊断是观察者侧信道，不是新的事务输入（0.9.0）**：
    `SummaryBudgetObserver` 是 `createStructuredSummary` / `createTextFallbackOutcome`
    尾部的可选参数；`notifyBudget` 在 `resolveCallRoute` 之后、首次 `callOnce` 前调用，
    并 `Object.freeze(plan)`。太早通知会把 `no_route` 或路由期 timeout 写成已使用预算，
    太晚则丢失 provider/校验/缩小/提交/persistence 失败。观察者同步抛错被catch；
    `Promise.resolve(observer(plan)).catch(()=>{})` 丢弃 async rejection，避免可选的
    JS 回调制造 unhandledRejection。失败路径不得靠 error cause：manual 的错误被
    `ManualCompactionError` 包装，transaction 也会换错误。engine 每个自动入口新建
    deadline.signal，manual新建 `AbortSignal.any([agentSignal,signal])`；用该signal为
    WeakMap key记录“最后一次通知的plan”，structured→fallback/recovery会覆盖为最后
    实际选用的一份。三个 catch（onTurnStopping内层、attemptCurrentTurn、compactNow）
    用 `failedBudgetTrace(signal)` 展平同六字段；成功仍用 observation，不重复覆盖。
    通知前失败（disabled、already、无合法选区、no_route、校验前取消）应缺省，不能
    为凑字段造预算证据。失败日志里的六字段表示已选定 plan，路由成功后才会通知，
    仍不是provider收到请求的独立证明；不记录原文/模型输出。此观察者不能改变请求、
    错误类型、提交、旧checkpoint、模式/档位公式。工程门禁见§5和README开发节。
27. **模式权威与预览不提交（0.13.0）**：`COMPRESSION_MODES=['auto','manual','preview']`，
    schema `mode` 无 default（volatile presence 用于区分旧配置）；`normalizeCompressionMode`
    在 mode 存在时严格验证并忽略 enabled，缺 mode 才 `enabled?auto:manual`。
    `resolveConfig` 输出 `enabled = mode==='auto'`；control snapshot 给 live mode 和派生
    enabled，旧运行 guard 继续读 enabled 就自然只在 auto 生效。`compactNow` 在事务入口
    对 preview 记 `manual/skipped/preview_only` 并返回 null，manual/auto 保持原流程；
    自动 hook 对 manual 记 `disabled`、preview 记 `preview_only` 并直接返回，不能只靠
    UI 隐藏按钮。新写入 mode 时同时写 enabled 镜像，但不得让镜像反向覆盖 mode。
    `previewNow` 必须 `agent.runMaintenance`（与手动提交互斥）并在组合 signal 内；
    非 preview 返回 `preview_mode_required`，不调用 LLM。`previewSurfaceRegion` 是 vendor
    region 的只读分支：相同 validate/prepare/summarize/observation/缩小检查，但 fake
    ids、`recover:()=>false`，没有 append/commit/flush/surface 写入。不要把预览做成
    “先 compact 再存旧文本”，也不要缓存候选供之后无状态应用；切换模式必须清候选并
    重新生成。`/reshape-preview` 只在 primary（共享 control 拥有者）注册一次；
    测试的 childCtx 要 `ctx.isolate(['compaction'])`，否则重复 Basic provider 是预期拒绝。
28. **Inspector 投影只读且严格脱敏（0.13.0；0.15.0 将 stateVersion 升为 2）**：`src/inspector.ts` 的
    `reshapeInspectorProjection` 返回 `{summary:false,stateVersion:2,...}`，状态仅由
    已提交事件 fold；不要在客户端或投影里读 provider 原始请求/响应。`surface` 按当前
    committed message 生成脱敏摘录，不复制 reasoning（只累计 hiddenReasoningChars），
    不复制 rawOutput/source payload/secret。普通节点 6000、checkpoint/summary 16000，
    truncated 要保留原 chars；schema 是 strict zod，输出给客户端前不泄漏额外字段。
    `compaction/summary` 先成 pending（保留 shadowedSeqs/token、provider/model、ids），
    紧接着的 replacement 捕获**精确替换前 surface 节点**和 after checkpoint；
    后续事件不能覆盖最后一次成功对照，prune 只更新 surface，不算 summary。
    replacement 的 shadowed 集合有两形态：显式 shadowedSeqs，或裸 replace 的位置
    范围（start/endInclusive，必须以当前 surface 端点解析）；不能用 seq 过滤，真实续跑
    有新 seq 的 system head。pending 遇到无关事件或 compaction/end 要清；无 after 不伪造。
    注册走 `Promise.resolve(ctx.sessionProjections.register(...))` 兼容同步 stub，
    dispose handle；只有共享 control 的 primary 分支注册，preset engine 不重复。
    UI 只消费 `useProjection('reshapeContextInspector')` 与既有 `contextPressure`；
    预览候选是组件 React state，不是 projection，不写 localStorage。
29. **`useDocumentPortal` 是返回 Portal 组件的 hook，不是 Portal 本身（0.13.0 实机抓到）**：
    `props.useDocumentPortal()` 返回由渲染器绑定的 Portal FC，然后才可 `h(Portal,...)`；
    直接把 hook 当组件会丢掉 children，模式状态虽 open/aria-expanded=true 但对话框不出现。
    组件测试 stub 必须让该函数返回可识别的 Portal 组件并断言它被调用、tree 出现该 type；
    只断言存在 role=dialog 的宽松 stub 会漏掉这个错误。真实浏览器回归在隔离 preview 完成。
30. **预览是上下文事务的 dry-run，但命令网关仍记审计日志（0.13.0 实机抓到）**：
    直接调 command handler 的旧测试只覆盖 `previewNow` 不追加事件，绕过了真实
    `remote.commands.execute`。真实 `/reshape-preview` 完成后追加两条 `command/run`、
    `command/done`（后者含候选全文），事件数 +2，但 surfaceOps、compaction 事件、摘要/
    检查点数、上下文节点全部不变。验收应断言“无新增 surfaceOp/compaction/checkpoint”，
    不要把“会话事件逐字节不变”当要求；UI/提示/文档也不能说没有写入会话。正式提交走
    `compactNow`，提交后才有新 checkpoint 与 replace。
31. **control 共享快照必须带显式摘要路由，否则 manual 会静默换模型（0.13.0 实机抓到）**：
    preset follower 用自己的 `reshapeConfig`，再叠加 host 的 control snapshot；旧快照
    只含 mode/数值，没含 `summarizationProvider/Model`。于是配置了 Strata 的真实会话里，
    自动与 primary `/reshape-preview` 用 Strata，但内置 `/compact` 命中的 follower
    `compactNow` 丢显式路由、回退到对话的 DeepSeek Messages，因历史 system update
    形状直接 111ms 失败（compaction/end 记 error，无摘要/替换）。修复是把显式路由两个
    字符串也放进共享快照并用单测覆盖 overlay；真实 manual 重试须成功且摘要 provider
    仍是 strata。不要把该失败当模型抽风或“压缩没得可压”，也不能只用默认云路由验收。
32. **原文召回只认成功遮罩，且只返回完整可见文本（0.14.0）**：
    `src/recall.ts` 的 `collectRecallableOriginals` 复用 inspector 的事件形状，但必须
    `compaction/summary` 后紧邻一条 category checkpoint 的 replace 才解锁
    `shadowedSeqs`；失败 summary、end 或裸 replace 都不能召回。去重后排除当前
    surface、缺失 seq、system/checkpoint/other 和空可见文本。`fullInspectorVisibleText`
    调 `displayText(content, Number.MAX_SAFE_INTEGER)`，不是读 provider 原始 payload；
    它保留与 inspector 相同的块语义但取消 6000/16000 截断，reasoning 仍只计数。
    不要为提高召回率把旧 checkpoint 或失败摘要 rawOutput 加进来，也不要返回隐藏推理。
    真实数据可能在同一会话有多个成功 summary；本例 2 个检查点共 9 个可召回节点，不是
    只有最近一次。
33. **工具注册/参数/分页是显式的，DSH 记录 tool 事件是正常成本（0.14.0）**：
    `defineTool` 声明隐式 open parameters（可选 query/seq/offset）和 strict oneOf 四种
    输出；execute 手验 seq/query 冲突、offset 仅 seq、非负整数、raw query≤200，再 await
    readEvents，前后 `exec.signal.throwIfAborted()`。index≤20/search≤5 是发现上限，
    read 每页≤4000 UTF-16 code unit，`nextOffset` 只在 hasMore 时非0；don't guess seq。
    工具不能调用模型或写状态，但 DSH 会把 tool/call、tool/result 正常追加到新轮，返回
    文本在后续上下文占 token；不要按命令日志/预览的“无 surfaceOp”误说零成本。验收时
    真实 turn 用 preview 模式避免轮末自动提交，同时预期正常 system 刷新 replace 与
    追加 append；assert 旧历史前缀不变、摘要/检查点仍是各2、旧cp仍在surface、hidden
    originals未恢复、没有新 compaction 事件即可，不要把会话事件总数当成不变。
34. **最近一次摘要尝试只投影已持久生命周期与白名单分类（0.15.0）**：
    inspector v2 view 增加 `lastAttempt`，无新事件/配置/摘要字段。`compaction/start` 新建
    running；summary 填安全 provider/model、可见摘要字符数、shadowed 数/token、数字
    usage/maxTokens；成功摘要的紧邻 replace 写 replacementSeq 与 lastCompaction；只有
    end 才转 succeeded/failed；elapsed 用事件顶层 time 的非负差。**不要**将 error.message、
    rawOutput、summary.text、source payload 或整个 usage 拷入投影；`classifyAttemptError`
    只回 reason 白名单和可选 timeoutMs。失败不制造 lastCompaction。无 end 的 start 在
    后续无关事件到来后标 interrupted 而不臆造 finishedSeq；替换前/后中断文案必须不同，
    后者说明 replace 已写入但缺收尾，不等于回滚或干净提交。真正的 JSONL torn-tail 解析
    属 DSH Session，不在本插件改写或假称修复。客户端诊断区只用本会话 projection 的
    `lastAttempt`；preview/skipped 无事务事件时仍走即时 notice/trace，不能声称覆盖它们。
## 4. DSH 组合（升级/安装最易踩的坑）

- 已验证宿主：DSH **0.3.0-rc.4**，安装包在
  `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\`。
  读 app.asar 内源码可用 Electron 当 Node：设 `ELECTRON_RUN_AS_NODE=1`，运行
  `& $env:DSH_NODE_EXECUTABLE <script.cjs>`（普通 node 不能直接 scandir asar）。
- DSH Web 把顶层 `compaction-basic` 禁用了，但每个 agent preset 的隔离
  `compaction` 组里还有一份自己的 `compaction-basic`。所以需要两层：
  - `cordis.patch.yml`：宿主层替换/禁用行；
  - `presets/{standard,chat,ptc,minimal,cordis}.patch.yml`：逐个 preset 的组内替换。
  这些 patch 是用脚本从安装版 web-app preset 生成的（整段复制后只替换压缩 provider）；
  **升级 DSH 后必须重新 `npm.cmd run generate:presets`**，不要手改或沿用旧 preset。
  生成后检查 `--dump-config` 里五个 preset 的压缩 provider 都是
  `reshape-context-compaction`/`dsh-reshape-context`，且 provider 不与 Basic 重复。
- 隔离调试最小步骤（当前 PowerShell 设置 `$env:DSH_HOME` 只影响本窗口）：
  ```powershell
  $repo = (Get-Location).Path
  $env:DSH_HOME = Join-Path $env:TEMP 'dsh-reshape-debug-home'
  New-Item -ItemType Directory -Force -Path $env:DSH_HOME | Out-Null
  dsh.cmd --profile rc-debug --from-default-profile web --dump-config | Out-Null
    dsh.cmd plugin --profile rc-debug add (Join-Path $repo 'dist\dsh-reshape-context-0.10.0.tgz')
  dsh.cmd --profile rc-debug --dump-config | Select-String 'reshape-context|compaction-basic|preset-'
  dsh.cmd --profile rc-debug --host 127.0.0.1 --port 0 --no-open
  ```
  `--from-default-profile` 不能省。`dsh plugin add` 会自动把包放进该 profile 的
  `dsh.profile.bundles`；重新安装同一 tgz 前先 `dsh.cmd plugin --profile rc-debug remove dsh-reshape-context`。
- 什么是“独立 profile”：它是 `$DSH_HOME\profiles\<name>` 下的一套独立依赖和组合；
  会话、凭据属于整个 DSH_HOME。调试不要用真实 home 的 `desktop`——本机 desktop 正
  在跑 DSH 本身。用临时 home + rc-debug 最稳。`desktop` 实际是
  `<local path removed>`。
- **不要和 billion-context 同装**：本机 desktop 的 billion-context 0.1.219 会
  disable `compaction-basic`/`command-compact`，并用 `bili-native`/`bili-compaction-gate`
  接管 compaction，还改 preset。两者功能重叠，未做共存测试。只在干净隔离 profile
  验证过 reshape。billion-context 正是本会话被多次压缩、恢复后没有持久旧上下文的原因；
  这也正是需要本 HANDOFF 的原因。

## 5. 已验证 / 没验证什么

### 0.15.0 摘要诊断投影与真实隔离浏览器验收（2026-12-19）

**源码门禁**：`npm.cmd run typecheck`、`npm.cmd test` 通过 **144 tests / 144 pass**；
新增 `tests/attempt-diagnostics.test.mjs` 4 项（真实成功字段与 usage、600049ms 实际形状
timeout 错误只投影 300000ms 分类、分类白名单、四个持久前缀/替换前后 interrupted），
`tests/inspector.test.mjs` 的成功生命周期调整并保留对照身份，`tests/client-bundle.test.mjs`
新增 2 项（成功数值卡；失败/中断/空态及替换前后区分、敏感字段不渲染），旧138项全保留。

**候选运行时与范围**：只把 `dist/dsh-reshape-context-0.15.0.tgz`（**261451 bytes**，
SHA256 `F595FBBBF1672CC6A1029FE1967BDAE5EA05314E3224B89643EBED1E49D90E4B`）
重装到隔离 `.preview/dsh-home` 的 `preview` profile：42531、本次 preview Chrome 9341。
真实 desktop 65389 与真实 profile 未访问/未改配置/未重启。该哈希是补 §5/最终重建前的
候选包，最终文档齐全包的大小/哈希与逐文件安装身份见 `.preview/main-0.15.0-delivery.json`。

**真实 UI**：复用既有隔离会话 `session-91c304ea-bb38-4301-ad3a-75d7a8467d76`，本次没有
发送新消息或调用模型。真实持久事件最后一次成功事务是
`compaction/start seq113 → summary seq114 → replacement seq115 → end seq116`；重新
导航到候选服务 URL 后，安装后的 0.15.0 浏览器在既有模式/before-after UI 之间显示
“最近一次摘要尝试”成功卡。DOM 值逐项与持久事件相符：手动、elapsed **160882ms**、
`strata-local / inkling-2-mini-sq-15`、摘要 **540** 字符、遮罩 **4 节点/370 tokens**、
usage input **1875** / output **1297** / total **20580** / cacheRead **17408**；文案为
“已完成，替换后的检查点已经写入。”。`data-reshape-last-attempt="succeeded"`，无失败
reason 属性、无横向溢出、分区文本没有原始 timeout 错误。

**只读证据**：UI 读取前后同一持久会话均 **151 行/150 个事件**，摘要/检查点各 **3**、
completed turns **5**，追加事件 **0**，旧前缀逐行不变；卡片没有生成新 compaction/surfaceOp。
原始日志在该成功事务前确有真实 `compaction/end seq109` 超时错误，成功 summary有
`rawOutput`，但浏览器卡片只显示安全分类/元数据（测试还以哨兵字符串验证二者不会进入
projection）。真实截图 `.preview/qa-0.15.0/01-real-latest-attempt-success.png`，机器证据
`.preview/qa-0.15.0/acceptance-diagnostics.json` 与 `acceptance-report.md`。

**边界**：本轮真实验收证明的是安装后的成功事务卡；timeout/failed、running、
interrupted（替换前/后）和空态由确定性投影/客户端测试覆盖，未为了截图再制造真实超时
或硬杀。投影中断只描述已读持久前缀，不改 surface、不写回、不伪造 end，不接管宿主
JSONL torn-tail 解析。验收后停 42531 并确认无 listener；真实 desktop、CDP9341 与既有
本地 Strata8080 保持原状。报告/日志无凭据值，发布前做本地密钥扫描。

**补记 0.14.0 后的本机 Strata 实测（此前只在外部验收报告，未进本页）**：2026-12-19
在隔离 preview 已把摘要路由改到 `strata-local / inkling-2-mini-sq-15` 完成一次真实
手动摘要和随后3次真实 `reshape_recall`。原 Qwen3.6 仍因官方 Arc B390 能力缺口未运行；
最终用官方 Inkling Windows SYCL 引擎+钉定模型，靠只在内存中的集成 Arc registry 兼容
探针启动，**不是普通桌面一键路径，也不保证升级后继续可用**。合成793字符原文，
首次真实摘要被 pi-ai 300000ms idle timeout（主/备共约600s）拒绝，未提交假摘要；
只在隔离 provider 调 `streamIdleTimeoutMs:900000` 并重试原轮后，manual 模式以本机模型
成功提交：约163760ms、540字符、4节点/370tokens、usage见报告，关键口令/四值保留。
之后3次工具调用读回 seq99 原文793字符逐字一致；消息/召回编排仍是原默认 DeepSeek。
完整限制/哈希/截图在 `.preview/strata-local/installation-report.md` 与
`.preview/strata-local/installation-status.json`；旧 LAN Qwen 路由和真实 desktop未动。
这不是0.15.0新包的再次模型验收，也不把单样本质量说成通用排名。

### 0.14.0 只读原文召回的隔离真实模型验收（2026-12-19）

**范围与包**：只操作隔离的 `.preview/dsh-home`、`preview` profile、42531 服务和
本次启动的 preview Chrome（CDP 9341）；真实 desktop 65389 与真实 profile 未访问、
未重启、未写入。先把候选运行时包 `dist/dsh-reshape-context-0.14.0.tgz`
（**240632 bytes**，SHA256
`8495DA3ED54B5D993BFD046831BFC3A903C7E82AC9EED4734E93E6E80F738AA1`）重新安装
到隔离 preview；`npm.cmd test` 当时 **138/138**，typecheck 与 build/pack 通过。
这个哈希是补 0.14 文档/最终重建前的**候选运行时包**，不要与最终文档齐全 tgz 的哈希
混同。最终重建、解包一致性与重装冒烟见独立交付报告
`.preview/main-0.14.0-delivery.json` 和 `.preview/qa-0.14.0/acceptance-report.md`；
完整原始事件、分析 JSON、截图和 driver 都在 `.preview/qa-0.14.0/`。

**使用已有真实历史，不是合成 fixture**：会话
`session-91c304ea-bb38-4301-ad3a-75d7a8467d76` 是两个真实 completed turns 的 0.13.0
验收会话，已有 committed summary seq22/52 与 replacement checkpoint seq23/53。
此刻 `readEvents` 为 60 个事件（不含 header row，rows=61，last seq=59），摘要/检查点
数各 2，active 历史 checkpoint 为 seq23、53。用真实浏览器在此会话输入一条 232 字符
新请求，要求只使用 `reshape_recall` 做索引→搜索→读取三步并回答原文要求与计数；
发送前检查器真实点击切到 **preview** 模式（`mode:preview`, `enabled:false`），
因此轮末不会自动提交新摘要。请求 seq70 的真实 `request/header.config` 是
`provider:"deepseek-official", model:"deepseek-flash"`，其 `header.tools` 实际含
`reshape_recall`（并且只有一个该名工具）。

**真实调用链**（tool call/result 都由安装后的 DSH agent loop 持久化）：

| 调用事件 | 真实模型参数 | 结果事件 | 返回文本字符 | 断言 |
|---:|---|---:|---:|---|
| 74 | `{}` | 75 | 2367 | non-error 单 text block；`total=9`、显示全部 9 条：seq 8,9,10,11,19,31,32,33,36 |
| 80 | `{"query":"一句话结论"}` | 81 | 390 | non-error；`totalMatches=1`，只命中 seq8，并显示查询词/命中摘录 |
| 86 | `{"seq":8,"offset":0}` | 87 | 798 | non-error；读到 639 字符可见原文，到末尾 `hasMore=false`，无后续误猜 |

真实模型最终回复：“原文开头要求给出一句话结论；读取的 seq 是 **8**，索引里的总节点数是
**9**。” seq8 的完整 user prompt 原长 639 字符，工具 read 文本中 `--- 原文开始 ---`
到 `--- 原文结束 ---` 之间与 committed event 的 `fullInspectorVisibleText(seq8).text`
**逐字相等**；不是从摘要重述。9 条索引包含两个成功 summary 的并集（第一轮5条：8,9,10,11,19；
第二轮4条：31,32,33,36），只扫描最近一个会漏掉 4 条。模型实际也没有调用任何其他工具。
原始证据：`real-recall.raw.json`、`real-recall-analysis.json`、
`real-recall-tool-results.json`、`recall-session-before/after.events.jsonl`；
可视化证据：[检查器提示](./.preview/qa-0.14.0/01-inspector-hints-readonly-recall.png)
和 [真实 UI 三次调用名与最终回答](./.preview/qa-0.14.0/05-real-recall-named-tool-calls.png)。

**隐私、只读和正常 DSH 成本（必须同时说明）**：
- 2 个可召回 assistant 节点有 2 个 reasoning 块、共 9561 chars。验收以 reasoning 文本
  每 60 chars 的非重叠切片检查三个结果：2 个切片在返回文本中出现，但两者都也存在于
  这些节点的**可见原文**（模型思考复述了最终可见答案），属于正常可见文本；仅存在于
  hidden reasoning、不在任何可见原文中的命中 **0**。另检查 2 个 summary `rawOutput`
  完整值在返回文本中命中 **0**。真实工具不返回 reasoning，只给隐藏计数。
- 原事件前缀与 baseline **逐字节一致**（仅正常追加）；before/after 事件数 60→94。
  摘要/检查点数仍各 **2**，没有新 `compaction/*`（含 start/summary/end），旧 checkpoint
  seq23、53 仍在 active surface；9 个被遮原文 seq 没有任何一个重新出现在 surface，
  没有修改/合并/替换旧检查点。实际 trace 的 turn3 两次 `turn-stopping` 都是
  `skipped/preview_only`，没有为验收偷偷调用 Strata。
- 把新轮的正常 DSH 操作和工具自身写入分开：这轮新增 34 条事件，其中 surfaceOp 是
  **13 个 append + 1 个 system 刷新 replace（seq64: 30→30）**。该 replace 在首个 call
  seq74 之前，是模型请求前 DSH 刷新 system prompt，不是 recall 恢复原文。3 次工具结果
  文本共 **3555 chars**（2367+390+798），DSH 正常把它们追加进新轮上下文并交给模型，
  后续请求会带这些 tokens。因此不能把这次验收写为“事件数不变”“零写入”或“零成本”；
  recall 只读的是既有历史/事务状态，并不阻止模型工具链的正常会话记录。

**边界/没验证**：只在 DSH 0.3.0-rc.4 隔离 preview 的一份两轮真实历史、一次真实云模型
turn（DeepSeek Flash）中验证；另一轮真实 Strata 摘要仅作为被召回历史来源，0.14 新工具
没有新增模型调用。未遍举其它 provider/OS、多窗口并发、超长历史或工具结果超过上下文窗口；
`tool/call`/`tool/result` 自然占用上下文，不承诺零 tokens。召回的是 inspector 语义的完整
可见呈现文本（text 原样、image 占位符、tool-call 可见名称/输入描述、其他块类型标记，
多个 text 块沿用无额外分隔的拼接），不是原 wire JSON、图片字节、隐藏 reasoning 或
provider rawOutput；旧 checkpoint/失败摘要/命令日志/system/未压缩 active 节点仍不可召回。
当前工具不做人工审核板、显式全局合并、按任意范围 dump 或自动注入。验收完成后停掉
42531 并确认无监听；真实 desktop 全程未打开。

### 0.13.0 三模式、预览与上下文检查器的真实隔离验收（2026-12-19）

**范围与包**：只操作隔离的 `.preview/dsh-home`、`preview` profile、42531 服务和我们
启动的 preview Chrome（CDP 9341）；真实 desktop 65389 和真实 profile 没有写入、重载
或重启。实机流程用候选运行时包 `dist/dsh-reshape-context-0.13.0.tgz`
SHA256 `C9DEA36151CBF63A1EAF99E5EA05255C6B3E35D019F870EDADD1F384345DA513`
（228721 bytes；`npm.cmd test` 127/127、typecheck、build/pack 均过）。之后只补本节和
外部验收报告，最终重建包的大小/哈希、解包逐文件比对和最终重装冒烟见
`.preview/qa-0.13.0/acceptance-report.md`；不要把实机包哈希与补文档后的 tgz 哈希混为
同一个值。完整报告/JSON/原始事件/截图都在 `.preview/qa-0.13.0/`。

**同一真实新会话** `session-91c304ea-bb38-4301-ad3a-75d7a8467d76`（两轮，不是 fixture）：
- **设置页**先以旧配置迁移显示 auto，再经真实 DOM 分别选 preview/manual/auto；每次
  UI checked 状态、概览、保存反馈与 profile patch（`mode`/`enabled` 镜像）一致。
- **自动**：第一轮真实 user prompt 639 字符，回复由 `deepseek-official/deepseek-flash`
  完成，`turn/end seq25 completed`。`turn-stopping` trace `outcome:compacted`，29845ms，
  structured attempts1；Strata `qwen3.6-35b-a3b-ud-q4_k_xl` summary seq22（859 字符，
  shadowed seq8–19 五节点/4101 token），checkpoint seq23（1200 字符，replace 8..19）。
  实际打开检查器：已应用对照左列 5 个原文节点、右列 checkpoint；当前 surface 为
  system seq7 + checkpoint seq23；23,290 字符的 system 明确显示 6,000 字符节选/截断，
  hidden reasoning 只计数；压力数字来自 contextPressure。
- **仅预览**：通过检查器切 preview（patch preview/false），真实云回复第二轮
  （94 字符问题，assistant seq36，turn/end seq38 completed）。两个 turn-stopping
  attempt 都是 `skipped/preview_only`，summary/checkpoint 数仍为 1，当前 surface 是
  seq30,23,31,32,33,36（无新替换）。随后真实点「生成预览」：`trigger:preview` trace
  `outcome:previewed/reason:ok`、14540ms、4 节点/1171 token；候选 903 字符、摘要模型
  Strata。真实 gateway 从 43 行到 45 行只追加 `command/run` seq42 与 `command/done`
  seq43（`data.text` **逐字保存完整候选**）；无新 surfaceOp、compaction、summary 或
  checkpoint，当前上下文节点不变。刷新后 React 候选消失，但 command/done 仍在会话
  日志——UI 已如实提示，不再声称零写入。`seq41 session/end-seed` 是重启/reload 的
  DSH 生命周期事件，不是预览写的。证据 `phase5b-preview-action.json`、
  `preview-candidate-ui.txt`、`preview-turn2.events.jsonl`。
- **手动**：经检查器切 manual，真实点「整理最近一轮」（`/compact`）。成功 attempt
  `trigger:manual/outcome:compacted/reason:ok`，14697ms，structured attempts1；Strata
  summary seq52（348 字符，shadowed seq31,32,33,36 = 1171 token）；checkpoint seq53
  （689 字符，replace 31..36），`compaction/start seq51 → summary seq52 → replace seq53
  → end seq54`，command/run seq50、command/done seq55 success。提交前整段原始行逐字节
  保持（前50事件），旧 checkpoint seq23 行不变；实际检查器的已应用对照变为第二轮
  user/context/context/assistant → 新 checkpoint，当前 surface 顺序恰为 seq30 system、
  seq23 旧 checkpoint、seq53 新 checkpoint，显示「本会话已应用的摘要次数 2」。随后
  通过同一检查器恢复 auto（patch auto/true），刷新后模式、最近 manual 对照、两个
  checkpoint 都从 committed 事件重建，预览候选仍为空。证据 `phase6-manual-apply.json`、
  `manual-turn2.events.jsonl`、`manual-turn2.trace.ndjson`。

**真实浏览器抓到的三个实现问题（已修、回归/实机复验）**：
1. `useDocumentPortal` 是返回 Portal FC 的 hook；初版把 hook 本身当组件，导致
   open/aria-expanded=true 但模态正文完全丢失。修为 `props.useDocumentPortal()`，
   加调用/返回 type 的组件回归；最终实机看到三种模态、对照和当前 surface。
2. 初版「预览不写会话/不保存」文案与直接 handler 测试漏了真实 command gateway：
   它会记 `command/run` + `command/done`（含候选全文）。宿主提示、客户端三处说明、
   README/DESIGN/HANDOFF 都改为“上下文/检查点未改动；命令和候选记入普通会话日志”，
   回归/验收改断言无新 surfaceOp/compaction/checkpoint，而非事件逐字节不变。
3. control 共享快照漏了 `summarizationProvider/summarizationModel`，导致 primary 的
   自动/预览用 Strata，而真实 `/compact` 命中 preset follower 的 `compactNow` 时丢
   显式路由，111ms 内在 DeepSeek Messages 因 system-update 形状失败（compaction/end
   seq47 error，无摘要/替换）。共享快照补两字段并加 overlay 回归；重装后同一会话重试
   manual 成功且 summary 仍是 Strata，得到上面的 seq52/53。失败尝试保留在会话审计
   日志中，inspection 只认 committed summary/replace，显示仍正确。

**边界/没验证**：仅一个两轮短会话、一个真实 cloud 对话模型与本地 Strata 路由；未遍举
其它 provider/平台、长工具链、并发跨窗口或多用户。检查器是 6,000/16,000 字符摘录的
展示投影，hidden reasoning 只计数，不是完整审计/可逆备份；原始事件仍在 append-only
日志。预览不是零日志、刷新即失的只是客户端候选；候选不能直接应用，要切 manual
重新生成/提交。手动成功反馈用的是 DSH `/compact` 自带英文文本，非本插件中文文案。
真实 desktop 全程仅确认 65389 仍在监听，没有访问其页面或写入其 profile；验收结束
停止 42531 服务并确认无监听。

### 0.12.0 本地摘要语义卫生、末尾 system 指令与修复诊断（2026-12-19）

**触发证据**：`.preview/strata-summary-only/acceptance-report.md`。上一版 Strata/Qwen
在大段第一轮需 json_repair/2；修复后的检查点把“只输出一个JSON对象”“version必须为1”
写进约束/决定，把“JSON已按字段表校验”写进验证，并把用户陈述放【已核实】。第二轮
虽 structured/1，也有“生成增量检查点”式目标和“模型直接回答”来源。

**最终实现**（0.12.0 源码）：
- `src/summarize.ts` 的 `callOnce` 保留原 `input.messages` 不变，把 `CHECKPOINT_PROMPT`
  或修复提示用 `createSystemMessage(prompt)` 追加为末尾 `system` 消息。最终修复次数、
  预算、超时、回退、事务均未变；没有修改 user 原文或用生成器文本替换用户历史。
- `src/checkpoint/instructions.ts` 只做温和而明确的来源约束：有依据事实/用户陈述；
  仅用户陈述的来源写“用户陈述（未独立验证）”；实际项目验证才可 passed，JSON 结构
  自检不是验证；修复时删原输出中的生成元信息。未改成上一候选那种过强“只能靠本说明
  就全空”的自检。
- `src/checkpoint/render.ts` 固定标题改【事实与来源】；schema 字段/枚举/上限/校验器不变。
- `src/diagnostics.ts` + `src/engine.ts` 的成功 attempt trace 新增 `initialIssues`、
  `finalIssues`、`rawOutputChars`；只记数值，不记摘要原文。`tests/engine.test.mjs`
  以首次非法再修复成功断言策略/初末问题数/长度，并断言日志不含摘要正文或 rawOutput。
- `tests/summarize.test.mjs` 明确断言初始/修复提示 role 为 `system`、真实前缀与输入
  messages 完全一致、修复提示也不冒充新用户任务；`tests/checkpoint.test.ts` 覆盖来源
  标签、提示边界、修复清理、渲染标题。全套 **110 项**通过。

**最终真实复验**（仅隔离 `.preview/dsh-home`，真实 preview Chrome/CDP；原 desktop 65389
未触碰；证据 `.preview/qa-0.12.0/accepted-run/`）：

| 轮 | 云端回答（均为 deepseek-official/deepseek-flash，含 reasoning+text） | Strata 摘要 | 表面 token | 耗时 ms |
| --- | --- | --- | --- | ---: |
| 1 | 北极星评审正文，1267 字符 | qwen3.6-35b-a3b-ud-q4_k_xl；structured/attempts1；issues 0→0；raw 1477 字符 | 9523→6164（−35.27%） | 51547 |
| 2 | 压缩后四问：recon_writer_freeze；2027-04-22 09:15；tenant_id+event_id；最多4次 | 同一本地模型/路由；structured/attempts1；issues 0→0；raw 649 字符 | 7361→6358（−13.63%） | 14993 |

- 会话 `session-80cd4c1c-9d71-4f68-8a85-61817e3a29b8`，自动检查点开；每轮
  `trigger:turn-stopping, outcome:compacted, reason:ok`，重复 engine 认领仍 skipped。
  assistant 的 source 证明两条聊天均是云端；两次 `compaction/summary` 的 provider/model
  均为 Strata/Qwen。原 `cordis.patch.yml` 前后 SHA256 仍为
  `73AB1E74E06C1D3991A23DFF97AD1CD3A26C0A3CD25E616E2527D7FE00DABAE6`。
- 内容人工+脚本复查：第一轮 goal 为生成评审备忘，六条 constraints 全是真实用户提出的
  输出要求（不调工具/不写文件/不输出思考过程/分节/末尾5检查项/保留数字名称）；第二轮
  goal 为回答四项，约束只有用户“只答四项、不调工具、不复述”。两轮都不含生成器
  JSON/字段/schema/version/数组上限/修复/检查点等元信息；verification 两轮均为空，
  facts 8+4 全部 source 为“用户陈述（未独立验证）”。第一轮 24/24 锚点保留；第二轮
  四问答案全部正确且仍有云端来源。详见 `acceptance-report.md/json`（由
  `analyze-accepted.mjs` 生成，含每项断言与文件哈希）。
- **迭代失败证据不删**：candidate1 structured/1 仍泄漏元信息；`real-run-rejected-empty`
  因过强提示得到全空检查点（schema 合法却语义全丢），立即回滚拒绝；candidate3
  json_repair/2 后首轮干净，但第二轮 structured/1 仍整段抄生成规则，拒绝。最终只把
  system 角色分离的 accepted-run 版本装入 preview；重装前/后日志在 qa-0.12.0。
  教训：schema 合法和压缩比例不是质量验收；必须检查 goal/constraints/verification
  语义，并保留失败候选用于对照。
- **边界**：只有单会话两轮小样本，云端重答每次随机，旧/新不是同一云正文严格 A/B；
  新第一轮耗时 51.5 s 比旧44.98s慢，不能宣称延迟或首次合法率稳定改善。最终两轮都未
  触发修复，修复路径由单测及 candidate3（当时仍 user 角色）实测提供旁证；system
  角色后的修复和 Strata 之外 provider 对末尾 system 的兼容性还需更多样本。未压测、
  未并发、未验证图片/超长32K边界。

0.11.0 曾只改控制页呈现/交互与版本/文档，保留同一运行时与 **108 项**测试，
已通过 `npm.cmd test`、`npm.cmd run typecheck`、clean 后重建、`npm.cmd run pack`、
`npm.cmd run verify` 和隔离 preview 的最终包 **15 阶段**浏览器复验；精确哈希/字节见
`.preview/main-0.11.0-delivery.json`。0.11.0 的渐进披露/即点即存/一次恢复验收见
下文同名小节；0.10.0 的受控真实驱动故障证据仍有效，对应未变的运行时。
0.9.0 发布时相对0.8.0的101项新增5项：
`summarize.test` 4项（结构化校验失败仍先通知精确plan、fallback provider失败通知、
同步抛错与冻结plan不能改成功事务、async rejection被丢弃不产生unhandledRejection）；
`engine.test` 1项（manual错误经包装仍从本次signal找回预算）。另扩展既有断言：
turn-stopping最终fallback失败、pressure失败、`summary_not_smaller`、timeout、父取消、
manual失败都含六字段；no_route在通知前失败不含字段。独立只读审查未发现P0/P1，指出
的 async rejection、plan可被JS修改、预路由口径三处均已修复。当前测试断言与0.8.0
tgz内实现对照，8项会明确失败于旧实现；同步抛错回归保护不能单独证明旧实现失败。

工程门禁：build 前删 `lib`，`tsconfig.build.json` `noEmitOnError`；`npm run verify`
依次 typecheck、干净构建+全量测试、pack、`scripts/verify-release.mjs`（lock两处版本、
client字节一致、无零字节根文件、三文档当前版本、tgz必需/允许条目与归档版本）。
`.github/workflows/ci.yml` 在 Node24 执行同一入口；本工作区没有 `.git`，CI文件不会
自行运行。删除了审计确认的根目录0字节误残留 `6.6`；修正旧文档的安装包路径。
Node engines 下限改为 `>=22.18.0`（测试直接跑一个原生 TS 文件），CI固定24。

真实provider四档小样本是在**最终0.9.0包构建之前**，用隔离preview当时已安装的
0.8.0最终包完成（0.9.0只改诊断观察者、工程/版本/文档；预算公式和请求路径相同）。
跑完已停旧preview并恢复隔离baseline；随后才构建0.9.0并在同一隔离preview最终安装，
做13阶段改版浏览器验收，报告 `.preview/qa-0.9.0/ux-0.9.0-verification.json`。观察是：
`auto/light` source2488→target622→effective3072，finalOutput1426，词面22/22；
`auto/balanced` 8829→1324→3072，1196，22/22；`auto/deep` 39448→768→8192，651，
16/22，漏 `AuditEnvelopeV7`、封存seq、重试、旧snapshot和shadow等；
`fixed/balanced` 5977→897→8192，1430，22/22。自动模式在39448时实际到8192，是
新的弹性证据；fixed精确发8192但仍受balanced软目标。3/4需一次JSON修复后成功；最终
usage只属成功调用，不含首次失败成本；软目标非硬保证（output/target 2.29/0.90/
0.85/1.59）。限制：每档只1次、单模型、assistant输出/推理不同导致source不可配对、
22项只是词面清单且不评价语义/幻觉、未测多模型或置信区间；不能普遍排名。未计入的
ACK-only探针已记录在报告，不能把它当质量证据。真实失败/取消/provider timeout仍未
实机故意制造；当时由确定性回归验证。该缺口已在0.10.0补做，但仍使用脚本化本地
provider，不是生产 provider 故障。旧正式tgz路径、bytes、SHA256与运行hash见
`.preview/main-0.9.0-delivery.json`（旧交付保留）。

0.8.0当时已通过：`npm.cmd test` **101 项**（build 后 tests/*.test.*）、
`npm.cmd run typecheck`、`npm.cmd run pack` 得到
`dist\dsh-reshape-context-0.8.0.tgz`。相对0.7.0的86项新增15项：
`summary-policy.test` 7项（默认/auto边界/固定上限/用户ceiling夹紧/三档target上限/
guidance不变量/非法输入）；`summarize.test` 5项（按输入估source并排除system、
自动首次/repair共享plan、三档同硬预算不同软目标、fallback自己的observation、
CJK字符floor）；`engine.test` 1项（真实Cordis engine构造/run/记录source16000→
effective4000/target1536 trace）；client新增1项（真实select只保存变化项、共享快照
往返/概览accepted非draft），另扩展忙碌/卸载/校验断言；preset新增1项（host与5个
生成补丁/生成器都含两个默认）。原有事务/选区/救生/旧checkpoint/schema的合成
回归继续全过；测试计数从86到101与上列新增相符。

0.7.0 当时通过：`npm.cmd test` **86 项**、typecheck/pack通过。slot 回归断言恰为 `main`、`sidebar.panellist`、
`settings.section`、`conversation.input.left` 四项，main key 与 sidebar id 都为
`reshape-context`，并显式断言没有 `plugins.tab` 与 `plugins.bundle.config`；新增
SidebarIcon 的可访问性/currentColor/16px与缺省20测试，CSS断言包含容器查询/主列
滚动契约；cleanup dispose=4。无新增引擎/配置/Host投影改动。

0.6.1 当时通过：`npm.cmd test` **85 项**。它曾保留 `plugins.bundle.config`、
`settings.section`、`conversation.input.left` 三项，并把控制页嵌入已安装描述页；
0.7.0 已按用户澄清废弃该嵌入方案，改为主侧栏独立设置页（见下文0.7.0小节）。

0.6.0 当时通过：`npm.cmd test` **85 项**（build 后 tests/*.test.*）、
`npm.cmd run typecheck`、`npm.cmd run pack` 得到 `dist\dsh-reshape-context-0.6.0.tgz`。
相对0.5.0（81项）新增4项客户端行为回归：
当前生效概览/两列单位/推荐默认值草稿/`Ctrl+S`（含同步双击去重）；保存/两开关忙碌
时原生 disabled 保持false、aria属性正确、焦点保留、并发写入被拒；卸载后 busy/notice
不再更新；非法值聚焦首字段、主机拒绝时保留草稿并可重试。0.6.0 没有引擎/配置改动；
85项仍全部通过，后文0.4.2/0.4.1/0.3.0的引擎、摘要、选区、压力与事务回归继续有效。

0.5.0 最终曾通过：`npm.cmd test` **81 项**（build 后 tests/*.test.*）、
`npm.cmd run typecheck`、`npm.cmd run pack` 得到
`dist\dsh-reshape-context-0.5.0.tgz`。当时相对 0.4.2（79 项）新增 2 项回归：
`control.test` 把安全两字段纳入 volatile 清单并验证其 live ref；`safety.test` 用宿主
真实 volatile refs + 隔离 preset engine 验证关闭/开启 autoSafety、把 ratio 提高到
80% 后16k token不再越线、再恢复低阈值后下一压力检查可压当前轮，且共享阈值记录
16000；`client-bundle.test` 验证完整控制页两个独立开关、autoSafety 写入、非法/范围内
数值与百分比→比例保存，以及 busy 时双开关禁用。原 0.4.2 的1项失败去重回归仍保留：
用真实 Cordis `ctx.serial('agent/turn-stopping')` 发射共享 payload 给宿主和隔离
preset 两个 engine；首 engine 的 structured+fallback 共失败 2 次后，第二 engine
被认领（不再新增调用），新的 payload 又能只走一个 engine 并成功 commit。
0.4.1 相对 0.4.0（当时 76 项）新增 2 项摘要回归：
最低推理档传给 primary/repair/fallback、可选元数据不可用时保持旧选项不失败；另有
preset 测试断言 host/五个 preset 的 `maxOutputTokens` 与默认常量同为 8192。
0.4.0 的 2 项客户端测试目前覆盖四槽位注册/dispose（0.6.1 移除了当时误用的目录标签，
0.7.0 又以 main+sidebar 替代 bundle config；现为 main/sidebar.panellist/
settings.section/conversation.input.left）、共享快照开关与防重入、busy 焦点、
失败/拒绝/只读/未就绪及 `aria-live`。测试用合成 Session、假 meter、测试 LLM 的
部分不能当真实验收。
0.3.0 的 P2 review 回归仍在：真实 `ctx.waterfall` 下双 engine
的压力失败只尝试一次、overflow 共享预算最多重试一次、延迟超过 timeout 和父
AbortSignal 取消都不提交 surface、非法压力容量只记录一次
`pressure_unavailable`。另覆盖 `autoSafety:false` 下的 `compactIfNeeded` 及原有的
选区、事务、模型切换、摘要修复/回退。

真实验收记录（2026-12-18，临时 `DSH_HOME=%TEMP%\dsh-reshape-lab`）：

- 在该 home 的 `rc-debug` profile（**headless 默认模板**）安装 tgz，用真实模型连续两轮
  简单文本对话成功。第一轮生成的 checkpoint 在 seq 23，第二轮 seq 42；最终 surface
  `[31, 23, 42]`，第一轮 checkpoint 的 seq 与内容保持不变。
- 真实路径暴露并已修两个 bug（均加了回归测试）：初始 system message 在
  `turn/start` 之后追加却被当成可压缩范围；续跑 replace 后 surface 非 seq 递增导致
  “surface order is not append-ordered” 报错。
- 启动真实模型需要设置 `DEEPSEEK_API_KEY`；实测只复制 `.credentials.yaml` 到新 home
  不够（`MISSING_CREDENTIAL`），启动后在另一个进程 export 也看不到。凭据细节不要写
  入仓库。
- 另在一个隔离 **web** profile 做过安装/组合 `--dump-config`/启动冒烟：五个 preset 的
  provider 都替换成功。**尚未**在该 web/desktop preset 路径中跑真实模型对话。
- `headless` 模板没有 web 的 preset 行，`--dump-config` 会有找不到 preset 的警告；
  用 `web` 模板核对 preset 更合适。真实两轮用的是 headless，所以不要把 headless 的
  单 provider 结果当作 Web preset 实际生效的证明。

真实 Web preset GUI 验收记录（2026-12-18，隔离 `.preview\dsh-home` 的 `preview` profile，
可见 Chrome 窗口 + 用户登录的真实账号；**未接触真实 desktop**）：

- 同一 session 连续 4 个 completed turn：1) 中文问候与身份问答；2) `write` → `read`
  → `pwsh` 列目录的多步工具轮（实际创建 `reshape-context-smoke.txt` 并回读）；
  3) 禁用工具，只凭先前检查点回忆文件名/内容及第一轮话题；4) **重启 preview
  server** 后 `read` 该文件确认内容未变。turn 3 的回答复述了两份旧 checkpoint
  的信息，turn 4 在重启后继续成功。
- 每轮 `agent/turn-stopping` 都有 1 条 `compacted` 和随后 1 条 `already_compacted`
  （其它实例 listener 的幂等跳过，没有二次摘要调用）：

  | turn | strategy / attempts | seq range | shadowed nodes / tokens | surface tokens |
  |---:|---|---|---:|---:|
  | 1 | structured / 1 | 9–21 | 6 / 1343 | 7180 → 6005 |
  | 2 | json_repair / 2 | 34–59 | 10 / 2236 | 8241 → 6329 |
  | 3 | structured / 1 | 74–79 | 4 / 1249 | 7578 → 6565 |
  | 4（重启后） | structured / 1 | 93–105 | 7 / 1317 | 7882 → 6808 |

- 旧 checkpoint 的 summary 与 user replace 事件在每轮前后逐字节比较相同：turn 1 的
  seq 25/26、turn 2 的 65/66、turn 3 的 83/84；turn 4 后的 seq 109/110 是唯一新增。
  各轮 `shadowedSeqs` 不含任何旧 cp。turn 2 的修复重试说明真实路径上的 JSON 修复
  兜底可用；所有轮 summary 严格更短并成功提交。
- 在 turn 3 后分别做了页面 reload 和完整停/启 preview server：会话文本与 4 轮 UI
  状态从磁盘恢复，新 token 重新进入后 turn 4 仍触发压缩。当时未覆盖 compaction
  事务中断后的崩溃恢复；该空白已由 0.10.0 的独立硬杀试验补上（见上方0.10.0小节，
  仅稳定start-only中间态）。
- 诊断与解析后的 session JSONL 留在本地 `.preview/`（gitignore；
  `session-turn1.jsonl`、`session-after-turn2..4.jsonl`、`reshape-trace.ndjson`）。
  不要提交这些运行时文件。

### P2 当前轮压力救生真实验收（0.3.0，2026-12-18）

同一隔离 `.preview\dsh-home` 的 `preview` profile、Chrome 独立 profile 中已登录的
真实账号（**未接触真实 desktop**）。为让普通工具轮跨阈值，临时在 preview profile
的宿主 `reshape-context-compaction` entry 设 `pressureThresholdRatio: 0.016`；
`--dump-config` 是 1 处 0.016 + 5 个 preset 的 0.8，启动 trace 的 6 个
`engine-constructed` 都是 `autoSafety:true`、`pressureThresholdRatio:0.016`（共享
快照）。真实 `contextWindow=1048576` 时阈值是 `16777`。验收完成后删掉临时 entry，
profile 恢复原 13 行并重启默认 `0.8`。

- **turn 5（首轮，修复前）**：发送真实 `read` 工具请求后，trace 记录 2 次 pressure
  `compacted`（seq 119–128，nodes 7，17684→16506；seq 133–143，nodes 5，
  17764→16530）、1 次 turn-stopping `compacted`、1 条其它 listener 的
  `skipped/already_compacted`。解析后的 session 有 165 条事件；turn 5 的
  `turn/start` seq 115，所有新 summary 的 `shadowedSeqs >= 115`；旧 cp summary/
  replace 的 seq 25/26、65/66、83/84、109/110 与 turn 4 snapshot 逐字节相同。
  见 `p2-pressure-trace.ndjson`、`session-after-turn5.jsonl`、`verify-turn5.mjs`。
- **review 修复并重新打包/重装后，turn 6 再验**：review 发现 overflow 重试计数原来
  是 per-engine（真实 Web 有 6 个 engine）且延迟成功的摘要在 abort/timeout 后仍可能
  提交；已改模块级共享状态、payload 认领和提交前 signal 复查，并加回归测试。之后
  发同样的真实 `read` 工具请求，trace 为：

  | trigger | outcome | range | nodes / shadowed tok | total tokens | below threshold | time |
  |---|---|---|---:|---|---|---:|
  | pressure | compacted/ok, structured/1 | 170–178 | 6 / 1292 | 17807 → 16739 | true（阈值 16777） | 2478ms |
  | turn-stopping | compacted/ok, structured/1 | 183–191 | 4 / — | — | — | 4482ms |
  | turn-stopping（另一 listener） | skipped/already_compacted | 196–196 | 1 / — | — | — | 0ms |

  解析 `.preview/session-after-turn6.jsonl`（200 条事件，上一份 turn 5 snapshot 165
  条）：**前 165 条逐字节相同**，包括全部旧 cp 的 summary/replace seq
  25/26、65/66、83/84、109/110、132/133、147/148、160/161。turn 6 的
  `turn/start` seq 166；summary seq 182 的 `shadowedSeqs=[170,171,172,173,176,178]`
  和 seq 195 的 `[183,187,188,191]` 全部 >=166；replacement seq 183、196 的
  `surfaceOp.replace` 范围也都在 turn 6 内；`turn/end` 是 completed，最后
  assistant 文本是「reshape-context 工具轮验证成功」。seq 195 把本轮 pressure
  刚生成的 checkpoint 183 也纳入并更新，这是同一轮再次收紧，不涉及旧轮。
  见 `reshape-trace-p2-fixed.ndjson`、`p2-pressure-trace-fixed.ndjson`、
  `session-after-turn6.jsonl`、`verify-turn6.mjs`。

这只证明当时真实 **压力成功路径**与单次/共享状态接线。overflow 重试、模型切换拒绝、
默认 0.8 自然压力、取消/超时、手动失败及 start-only 硬杀恢复后来已在 0.10.0 的
隔离脚本化 provider 验收；它们不是生产 provider 故障。功能级共存仍未验收。

控制页验收记录（2026-12-18，临时 `DSH_HOME=%TEMP%\dsh-reshape-ui-lab`，独立
`rc-ui` web profile，GitHub Chrome 159 headless + CDP；**未接触真实 desktop**）：

- 安装 0.2.0 tgz 后 `--dump-config` 正常，6 处 `reshape-context*` 是 1 个宿主层
  entry + 5 个 preset 内部 entry；启动本地 Web GUI，设置导航出现「重塑上下文」，
  页面渲染完成，无 Console 异常或 slot 崩溃。
- 实测开关关闭/开启、`maxOutputTokens` 1600→2048 保存、刷新后值仍在；非法
  `timeoutMs=5` 被客户端拦截并标红（`aria-invalid`），还原修改恢复；持久化位置为
  `$DSH_HOME\profiles\rc-ui\cordis.patch.yml` 的 `reshape-context-compaction` 行。
- 浅色/深色主题的开关和页面都截图核对；浅色开启态 thumb 曾与轨道同色，已修并复测。
  `plugins.bundle.config` 的插件详情页面板也实际打开验证过一次。
- UX subagent 审查后修了两个反馈缺陷并复测：对已标红字段继续输入仍非法的值时错误
  保留（输入时重新校验该字段，通过才清错）；开关反馈独立显示在开关所在卡片里，
  不再跑到参数卡的保存反馈区。另给 switch 补了 `aria-describedby`（关联说明文字）
  和“切换立即保存”的说明，并通过 `aria-invalid` 仍为 true、反馈位置和实际保存复测。
- 上一轮控制页验收本身没有使用真实模型；之后补做的真实 Web preset 4 轮见上
  （走的是 0.2.0 默认 enabled=true 配置）。还没有在真实模型运行中通过设置页切换
  enabled 再验证下一轮行为，也没有在真实 desktop 装它。

### 0.4.0 对话开关与插件页入口验收（2026-12-18）

仍用隔离 `.preview\dsh-home` 的 `preview` profile 与独立 `.preview\chrome-profile`
的 Chrome/CDP；真实 `desktop` 未动。最终 0.4.0 tgz 隔离重装（`dsh plugin ... remove`
→ `add` → `--dump-config` 仍是 6 处压缩 provider），preview 实际启动并重进页面：

- 对话输入栏左侧显示原生 `button role="switch"`，名称「自动检查点」、`aria-checked=true`，
  `title` 指向完整设置路径也为开；样式来自组件自己的 `<style>`（显示后 track 为
  `rgb(15, 17, 21)`，不是未套样式的默认按钮）。实际 DOM 文本为「自动检查点 开」，
  宽度 132px、高 28px，位于输入栏工具栏内。
- 点击对话开关后 `aria-checked` 变 `false`、文本变「关」；隔离 profile 的
  `cordis.patch.yml` 出现 `id: reshape-context-compaction`，`enabled:false` 并带
  `auto:false`、`autoSafety:true`、`pressureThresholdRatio:0.8` 及当前参数。
  reload 后开关仍为关；进入左上角「插件」→ 标签条新增的「重塑上下文」，完整控制页
  内 `.dsh-reshape-switch` 也为 `aria-checked=false`（同一共享 form 的实时读）。
- 从插件页开关点回开，页面显示「已保存，自动压缩已开启。」；返回对话，
  `[data-reshape-conversation-toggle]` 也同步为 `aria-checked=true`。此时显式 override
  被配置系统归一为默认并移除，`cordis.patch.yml` 回到原 13 行。此次真实验证覆盖
  **对话开关 → profile 写盘 → 刷新 → 插件页共享状态 → 反向写回 → 对话同步**；
  没有在这轮用真实模型消息再次验证 enabled 关闭后的下一轮不压缩（该行为在 0.3.0
  单测及 earlier preview 控制页验收覆盖）。
- 插件页标签条实际 DOM 为 `[已安装, 重塑上下文]`；点击后 `aria-selected` 切到
  「重塑上下文」，完整页的标题/说明/参数控件与设置页一致。原 **设置 → 重塑上下文**
  仍打开并可切换；`plugins.bundle.config` 仍注册。截图（本地 `.preview/`，未提交）：
  `shot-0.4.0-conversation-styled.png`、`shot-0.4.0-plugins-tab.png`、
  `shot-0.4.0-reshape-tab.png`、`shot-0.4.0-final-conversation.png`。
- 这次 0.4.0 UI 验收未使用真实模型发送新消息；0.3.0 的 turn 1–6 和 0.2 的真实
  轮末/P2 证据仍见上。新增控件未验收深色主题截图和移动端窄屏布局（CSS 用 `@container`
  在 <=560px 隐藏开/关文字，但未实机确认）。

### 0.4.1 P11 真实长轮：从失败到重压成功（2026-12-18）

这一项是用户纠正分工后的真实场景：**由隔离 preview 网页版里的 DSH 自己开发 P11，
我们只观察/验收 reshape**，不再自己写 P11。第一轮通过可见网页 composer 发出的
需求是 `P11-SuperApp/SA`（PyQt6 SA Studio）的 dbadmin 多条件 OR 列筛选。DSH
（DeepSeek-V4.1-Flash，推理 High）在 1 个 turn / 89 个 step 内真实编辑 5 个文件，
`+960/-109`，最后报告 smoke OK；我方随后在 SA 目录独立复跑
`conda run -n py310qt6 python scripts/smoke_test.py`，与 DSH 一样退出 0、输出
`tools: ['console', 'dbadmin', 'home', 'notes']` 与 `SMOKE OK`（stderr 只有
Qt offscreen/字体目录警告）。PyQt6 6.11.0 是 DSH 在那轮自己装进该 conda env 的；
测试只用临时 DB，不触碰 `DBs/`。

**0.4.0 的失败（已保留原始证据，不掩盖）**：

- 该真实轮次 turn 1 的 `compaction/start` 在 seq 689 和 693 各一次，`compaction/end`
  seq 692/696 两次错误相同：`structured summary failed (summarization truncated at
  the token cap (incomplete checkpoint)); fallback also failed (...)`。中间没有
  `compaction/summary`、没有带 `surfaceOp.replace` 的 checkpoint；`turn/end` seq 697
  仍是 `completed`。即两个 engine 实例都失败，surface 未变、上下文约 19%。
- 对应 `.preview/p11-turn1-reshape-trace.ndjson`（从
  `reshape-trace-ui-0.4.0.ndjson` 复制固定）两条 `attempt`：
  14:36:39.414Z `a24bd549-…`、14:36:52.622Z `023644a3-…`，都是
  `trigger:'turn-stopping'`, turn 1, `outcome:'failed'`, `reason:'summary_failed'`,
  `startSeq:8`, `endSeq:686`, `shadowedNodes:193`, `shadowedTokens:163605`,
  `surfaceTokensBefore:169442`，耗时分别 13517ms / 13207ms。第二个 engine 在第一个
  失败后重做了同一次昂贵摘要（成功时它会跳过，失败时没有共享失败认领）；这是可见
  的冗余，但本轮修复优先解决两实例共同遭遇的截断根因，没有改多 engine 失败语义。
- 失败是 finish `max-tokens`，不是模型输出 schema 校验失败。旧调用没有给 compaction
  请求显式设 `reasoningEffort`，默认输出预算是 1600；主对话是 High，真实模型会把
  输出额度先用于推理。把 1600 提高前先保留了这个失败快照；解析后的
  `.preview/p11-session-after-turn1.jsonl`（2,965,010 bytes）和截图
  `.preview/shot-p11-turn1.png` 是该状态。

**0.4.1 的修复与同一真实轮的重压验收**：

- `resolveCallRoute` 用 `ctx.llm.resolveModelInfo()` 的
  `reasoning.efforts[0].id` 选最低档，传 `reasoningEffort`；找不到元数据则保持
  adapter 默认，不写死 Low/平台特判。primary、validation repair 和新的
  `createTextFallbackSummary` 共用该 route 及当前 `maxOutputTokens`。默认和 host/
  五个随包 preset 的预算从 1600 改 8192，仍由严格 checkpoint schema 限制最终字段。
  `npm.cmd test` 由 76 → **78 项通过**，typecheck 通过。失败时双实例重复调用问题
  未冒称已修。
- 0.4.1 tgz 隔离装入 preview（profile dependency 由0.4.0→0.4.1）并重启；新 trace
  `.preview/reshape-trace-ui-0.4.1.ndjson`。在同一 P11 会话通过网页输入栏发
  `/compact`，trace 出现 `trigger:'manual'`, attempt
  `c08c645a-6c79-418e-85b8-50acc684e2a7`, `outcome:'compacted'`, `reason:'ok'`,
  `elapsedMs:11328`, `startSeq:8`, `endSeq:686`, `shadowedNodes:193`,
  `shadowedTokens:163605`, `strategy:'json_repair'`, `attempts:2`。
- 解析 `.preview/p11-session-after-compact-0.4.1.jsonl`（708 条）：seq 700
  `compaction/start`；seq 703 `compaction/summary` 的 `maxTokens:8192`, usage
  `inputTokens:2509, outputTokens:1485, cacheReadTokens:136320, cacheWriteTokens:0,
  totalTokens:140314`；seq 704 `user/message` 的 source 是
  `{kind:'compact-checkpoint'}`、`surfaceOp:{op:'replace',startSeq:8,endSeq:686}`；
  seq 705 `compaction/end`；seq 706 `command/done` 文本为
  `Compacted 193 history items (~163605 tokens).`。摘要正文单块 2984 字符。原日志
  seq 8..686 仍在 append-only 记录中（只是不再在 surface；不可把“压掉”说成删除）。
- 可见 UI 在 `/compact` 后显示「已压缩 193 条历史记录（约 163605 tokens）」「在侧栏
  查看压缩摘要」，上下文指示从约 19% 降到 **4%**。证据截图
  `.preview/shot-p11-compact-0.4.1.png`。这次证明的是 0.4.1 摘要设置能在同一个真实
  超长轮克服原先 `MAX_TOKENS` 并提交 checkpoint。

**第二轮真实开发尝试曾因账号额度被挡住（历史；同日稍后用短轮接续）**：

- 通过同一网页 composer 发出下一个 P11 切片（单列排序扩为多列排序/管理 UI/兼容
  测试与 README）。会话记录 `turn/start` turn 2、`step/start` step 1、request/header
  后，seq 718 `assistant/attempt` 的 finish 是 error：
  `code:'ACCOUNT_QUOTA', status:402`, message
  `Insufficient Balance (request_id: 2f0e46d9-d67f-461d-9032-7d9e59b0ff07)`；
  seq 720 `turn/end` reason error。UI 显示「处理失败 / 当前请求的额度已用尽」。
  这不是 reshape-context 的异常：模型请求没成功，所以没有正常轮末，没有新的
  `attempt`/summary/checkpoint，也没有对 P11 文件做第二轮修改。快照
  `.preview/p11-session-after-turn2-quota-failed.jsonl`（722 条，前 708 条与
  上份一致）与 `.preview/shot-p11-turn2-quota-failed.png`。

### 后续：拆成三个短轮，0.4.1 自动轮末连续三次成功（2026-12-18 晚）

用户要求继续，并明确不要让网页测试 DSH 单次对话跑太久（否则调试 reshape 太耗时），
同时让 P11 写一份「应用开发经验」文档。仍然是同一个隔离 preview（42531、已安装
0.4.1，关键编译文件与最终 tgz 一致），没有碰真实 desktop。发下一条消息后，DSH
会话在 seq 721 记录 `model/selection` → `deepseek-official/deepseek-flash`（seq 727
显示 model-selection 注入）；turn 3 第一个 step 请求仍为 high，随后 seq 741 改为
`reasoningEffort:'low'`，此后 UI 显示 Low。这里只陈述实际路由切换，不声称账户被
充值或改了真实 desktop 的模型选择。

按「一次只交一个成果」拆三轮，DSH 自己完成：

| turn | 窄任务 | DSH 报告用时 / 步数增量 / 编辑 | 我方独立核对 |
| --- | --- | --- | --- |
| 3 | 只写 `P11-SuperApp/应用开发经验.md`；不改代码、不跑测试 | 47 秒 / 4 步 / `+118 -0`，只新增此文件 | 读完 118 行、11891 bytes、7 节；文中明确“未改代码未跑测试”，所引 smoke 结果标为既有记录 |
| 4 | 只做 store 层多列排序契约 | 1 分 48 秒 / 9 步 / 2 文件 `+310 -8`（store +95/-8，smoke +215） | 实读 `SortKey`/`sort_keys` 改动与新增断言；独立 `conda run -n py310qt6 python scripts/smoke_test.py` 退出 0、`SMOKE OK` |
| 5 | 把 store 契约接入可见 UI，补 UI smoke 与 README | 4 分 11 秒 / 36 步 / 4 文件 `+780 -44` | 独立重跑 smoke 退出 0、`SMOKE OK`；确认按钮“多列排序…”在 `page.py:325`、`SortDialog` 在 `dialogs.py:856`，README 已列出用法/限制 |

三轮产物是真实代码/文档，不是我方代写 P11：

- 文档 `P11-SuperApp/应用开发经验.md`：从 OR 切片提炼需求边界、数据层/对话框/页面
  分层、状态变化表、旧接口兼容、SQL 空值/分页/OR 测试、环境与沙箱教训、交付清单；
  明确“只改一个可验收切片、不顺手扩功能”。118 行，7 个二级节，SHA256
  `f0bb7e608e4d2f8251f9389f32ace26d10283c92d121182478e3e0be1f903dcc`。
- 多列排序：store 的 `fetch_page(...sort_keys: Iterable[SortKey])` 支持按列表顺序
  的主次多列、每列 ASC/DESC、参数绑定、NULL 与稳定分页；旧 `order_by` 单列调用保留，
  `sort_keys` 与 `order_by` 互斥，非法列/方向/重复列抛 `ValueError`。页面新增可见的
  “多列排序…”按钮与 `SortDialog`（添加下一优先级、方向、上移/下移、移除、清空），
  表头点击仍为单列快捷排序；摘要例如 `排序：1. grp ↑ → 2. score ↓`。切换表/库重置，
  重命名同步所有键，删列/刷新只剔除失效键，与 OR 筛选/搜索/分页/增删行共存。
  README 新增用法与限制：不支持自定义 NULLS 顺序/自然排序/表达式排序、不持久化
  排序方案，CSV 导出仍整表原始顺序、SQL 控制台/表关联不套用页面排序，仍不支持
  AND/OR 混合嵌套或按筛选结果导出。

**自动轮末实测（都是 `trigger:'turn-stopping'`, `outcome:'compacted'`, `reason:'ok'`）**：

| turn | trace 耗时 | 被遮节点 / shadowed tokens | surfaceTokens before → after | strategy / attempts | summary usage `outputTokens` |
| --- | --- | --- | --- | --- | --- |
| 3 | 4160ms | 10 / 9300 | 17409 → 8672 | `structured` / 1 | 1007 |
| 4 | 5890ms | 23 / 27924 | 36596 → 9551 | `structured` / 1 | 1484 |
| 5 | 7837ms | 83 / 63529 | 73080 → 10422 | `structured` / 1 | 1589 |

- 三次都只调一次结构化摘要便通过（`attempts:1`），无需 repair/fallback，更不需手动
  `/compact`；对应 `compaction/summary` seq 762/843/1115（`maxTokens:8192`），
  `user/message replace` 的 source 都是 `compact-checkpoint`，seq 763/844/1116。
  turn 5 输出 1589 已到旧 1600 上限边缘；实际 input tokens/total 可见原始事件。
- 每次第二 engine 都记 `outcome:'skipped', reason:'already_compacted', elapsedMs:0,
  shadowedNodes:1`，没有再次调用摘要模型。第一 engine 提交后第二 engine 的
  `startSeq/endSeq` 是 checkpoint 自身（763/844/1116）；幂等语义符合，不是新失败。
- 逐轮冻结的解压快照：`p11-session-after-turn3-doc-short.jsonl`（767 条）、
  `p11-session-after-turn4-store-short.jsonl`（848 条）、
  `p11-session-after-turn5-sort-ui-short.jsonl`（1120 条）。每份都与前一份逐行比较；
  旧快照的所有行原样位于新快照前缀（`priorPrefixIdentical:true`），没有重写旧
  checkpoint 或原始历史。手动期的 seq 703 summary / 704 replace 也在内；raw seq
  8..686 仍可读。UI 最终显示上下文 3%；截图
  `.preview/shot-p11-turn3-doc-auto-compact.png`、`...turn4...png`、`...turn5...png`。
- 轨迹固定副本：`p11-turn3-doc-reshape-trace.ndjson`、`p11-turn4-store-reshape-trace.ndjson`、
  `p11-turn5-sort-ui-reshape-trace.ndjson`；全量是
  `.preview/reshape-trace-ui-0.4.1.ndjson`。共 3 个自动 success 各 7.8s/5.9s/4.2s，
  多轮自动语义与旧 checkpoint 保留这项早先缺口已补齐。0.4.1 代码无需再改。

### 0.4.2 多 engine 失败去重：合成失败回归 + 真实自动轮成功（2026-12-18 晚）

- 0.4.0 的真实失败 trace（`.preview/p11-turn1-reshape-trace.ndjson`）显示同一
  `turn-stopping` 被两个 engine 各尝试一次：两次失败耗时 13517ms / 13207ms，
  都从 seq 8 选到 686，都是 structured + fallback 后 `summary_failed`。0.4.2 在
  `src/engine.ts` 以模块级 `WeakSet<object>` 在取消检查后、第一次 await 前认领
  listener 的完整 payload 对象；已有 owner 时仅记一次
  `outcome:'skipped', reason:'claimed_by_other_engine', elapsedMs:0`，不读选区、
  不调 LLM。WeakSet 使旧事件可回收，新事件是新对象可合法重试；无 event 的直接
  `onTurnStopping` 调用保留原行为。
- `tests/safety.test.mjs` 的新增回归用真实 `ctx.serial('agent/turn-stopping')`
  把同一 payload 交给宿主 engine 和 `ctx.isolate(['compaction'])` 的 preset
  engine。第一实例 structured + fallback 失败共 2 次调用，第二实例只记
  `claimed_by_other_engine`；surface 未动且只开一个 compaction transaction。
  改发一个新 payload 后第一实例可用同一条摘要路径成功 commit，证明失败没有封杀
  后续重试。`npm.cmd test` 79 项全过（比 0.4.1 的 78 多这一项），typecheck 通过，
  tgz 为 `dist/dsh-reshape-context-0.4.2.tgz`（最终文档包约 131kB）。
- 0.4.2 经 `dsh.cmd plugin --profile preview add ...0.4.2.tgz` 只更新隔离
  `.preview\dsh-home` 的 preview profile，重启同端口 42531；新 trace
  `.preview/reshape-trace-ui-0.4.2.ndjson`。在下一真实短轮（P11「开发库」可见
  UI 接入，167 steps、约 1m43s）中，turn 7 自动 `turn-stopping`：
  `outcome:'compacted', elapsedMs:15431, startSeq:1257, endSeq:1392,
  shadowedNodes:46, shadowedTokens:26339, surfaceTokensBefore:37539,
  surfaceTokensAfter:12584, strategy:'json_repair', attempts:2`。**第二 engine
  只有一条 `outcome:'skipped', reason:'claimed_by_other_engine', elapsedMs:0`**，
  无 startSeq/endSeq、没有再次调用摘要。固定副本
  `.preview/reshape-trace-ui-0.4.2-turn7.ndjson`。
- turn 7 解压快照 `.preview/p11-session-after-turn7-devlib-ui-short.jsonl`
  （1403 条），相对上一轮 `p11-session-after-turn6-devlib-data-short.jsonl`
  （1253 条）的旧行全部逐字节相同（`priorPrefixIdentical:true`）。seq 1398 的
  `compaction/summary` 为 `maxTokens:8192`、outputTokens 2313；seq 1399 是
  `surfaceOp.replace(1257..1392)` 的 compact-checkpoint；turn/end 在 1401 为
  completed。UI 显示上下文 3%，截图
  `.preview/shot-p11-turn7-devlib-ui-auto-compact.png` 可见输入栏开关仍开启。
- 同一 0.4.2 preview 随后两次自动轮也成功，三次均只有一行 `compacted` 和一行 0ms
  的 `claimed_by_other_engine`：turn 8（P11 UI 回归测试短轮，1m28s/176 steps）
  `elapsedMs:7057, startSeq:1407, endSeq:1472, shadowedNodes:22,
  shadowedTokens:14930, 27514→13194, json_repair/2`；turn 9（README 文档短轮，
  21s/182 steps）`elapsedMs:5019, startSeq:1487, endSeq:1526, shadowedNodes:14,
  shadowedTokens:8052, 21246→13887, structured/1`。快照
  `p11-session-after-turn8-devlib-ui-tests.jsonl`（1483 条）、
  `...turn9-devlib-doc.jsonl`（1536 条），各自旧行逐字节保持为前缀；固定 trace
  `.preview/reshape-trace-ui-0.4.2-final.ndjson`，最后截图
  `.preview/shot-p11-turn9-devlib-doc-auto-compact.png`。turn 9 summary seq1531
  `maxTokens:8192`、outputTokens1210，replace 后 turn/end seq1534 completed。
- **证据边界**：0.4.2 的真实自动轮验证的是成功提交与第二实例 claimed skip；
  模型失败时不再重复调用的直接证据是上面的真实 Cordis 双 engine 回归测试，
  0.4.2 运行时尚未故意制造一次模型摘要失败。不要把成功轮说成离线/线上失败复现。

### 同期 P11 新工具「开发库」交付与独立验收（仍只由隔离 preview DSH 编写）

- 按用户要求把工作拆为四个短轮：turn 6 只写只读数据层（新增
  `app/tools/dev_library/library.py`、导出）并把临时夹具测试加入 `scripts/smoke_test.py`；
  turn 7 只注册可见 `DevLibraryPlugin` 和只读 `DevLibraryPage`；turn 8 只把
  临时 UI 夹具断言固化到 smoke；turn 9 只更新 `SA/README.md`。我方只发窄指令、
  查看/处理临时目录审批、独立验收，没有直接改 P11 源文件。最终 DSH 会话显示
  9 轮 182 步，上下文已压回 3%。
- 用户可见入口为 P11 侧栏自动发现的工具「开发库」（id `dev_library`，图标
  `folder`，排序40），工具清单是 console/dbadmin/dev_library/home/notes。页面
  左侧列根目录的22个非隐藏一级项目、右侧显示名称、完整路径、目录 mtime、
  根部 README 文件名和只读 `QPlainTextEdit` 正文，并有「刷新」。没有根部
  README 或空文件时正文严格为空白；P11-SuperApp 的 `SA/README.md` 存在但不被
  当作根部 README，文件名显示「无」且正文为空。只读纯文本、无 Markdown 渲染、
  无 AI/网络/写回/导出；数据只在调用/刷新时实时枚举，层区分 `library.py` /
  `plugin.py` / `page.py`。用户文档是 `P11-SuperApp/SA/README.md` §6。
- 真实根只读调查（不再改任何外部项目）：22个一级目录、9个有根部 README、13个
  没有；名字清单和每个 README 的文件名/字节数/SHA256、目录 mtime 基线在
  `.preview/devlib-root-baseline.json`，最终对照在
  `.preview/devlib-root-final.json`。除 P10 自身的 README/mtime 因本轮 reshape
  文档更新而改变外，其余21个项目（含 P11）的根元数据与全部基线 README 哈希
  逐项一致；没有新增/移除项目或 README。生产模块的导入仅 stdlib / PyQt6 /
  app.framework / 同包模块，写入只发生在 `QPlainTextEdit.setPlainText` 的内存
  显示，没有外部写、网络、LLM 或 subprocess 调用。
- 我方独立复跑最终 `conda run -n py310qt6 python scripts/smoke_test.py`：
  `SMOKE OK`、退出码0，`tools: ['console','dbadmin','dev_library','home','notes']`。
  smoke 的 `check_dev_library_page` 用真实插件创建页面、只指向临时夹具，覆盖初始
  选择/信息、只读、空 README 与无 README 严格空白、切换不残留、刷新保留选中并
  重读、删除当前项后回退清空。另用 `.preview/verify_devlib_ui.py` 在独立临时
  app 配置目录启动完整 P11 窗口（offscreen，加载系统字体仅供截图），真实根
  `open_tool('dev_library')`：22项/9 README/13无、P10 正文与数据层一致且刷新后
  保留、P11 嵌套 SA/README 存在但 UI 正文为空，退出码0；机器可读报告
  `.preview/devlib-independent-ui-verification.json`。可读截图
  `.preview/p11-devlib-p10-readme.png`（有 README）、
  `.preview/p11-devlib-p11-no-readme-blank.png`（无根部 README 的 P11，正文框空）。
- 测试环境说明：DSH 的初次/临时权限调用曾因系统临时目录 `PermissionError`
  退出1（断言尚未执行），经允许的隔离临时目录权限后同一最终命令退出0；不把
  沙箱失败算作产品失败。真实目录只读，UI 独立探针的 app 配置/日志只在临时目录。

### 0.5.0 前置落地审计、实时安全控制与真实 preview 验收（2026-12-18 晚）

- **先审计再开发，发现并修复了文档未同步而非代码缺失**：审查开始时隔离 preview
  `node_modules/dsh-reshape-context` 的 manifest 和61个 lib 文件与本地0.4.2逐字节一致；
  `npm.cmd test` 79项、typecheck、最终 tgz SHA256 967F…1E0E都吻合。但实际打开
  Plugins→重塑上下文，详情仍显示旧候选的0.4.1/78项文本，因为最终重新 pack 的
  0.4.2 tgz（仅 README/HANDOFF 文档比安装候选新）没有重新安装。我们用
  `plugin remove` + `plugin add` 最终0.4.2，重启后实际详情显示0.4.2与79项，安装
  README/HANDOFF 哈希与本地最终文件相同；截图 `.preview/audit-0.4.2-reinstalled-detail.png`
  与修复前对照 `.preview/audit-0.4.2-plugin-detail.png`。教训：**源码哈希一致不代表
  展示文档一致；最终 repack 后必须重装最终 tgz 并打开页面确认。**
- **已实现功能实际落地证据**：完成上述重装后，真实预览 Plugins 页存在两个 role=tab
  「已安装」「重塑上下文」，选择后完整控制页可见 enabled=true、数值
  8192/60000/1；点击控制页 enabled 开关会即时显示「已保存，自动压缩已暂停。」并把
  preview `cordis.patch.yml` 写到 `enabled:false`，再点回为true且 override 被移除；
  原会话的 `data-reshape-conversation-toggle` role=switch/aria-checked=true/开。
  trace 的六条 `engine-constructed` 为 enabled:true/autoSafety:true/ratio0.8/timeout60000。
  审计矩阵 `.preview/audit-landing-2026-12-18.md`。仍不把合成测试冒充真实 overflow/
  模型切换/取消/崩溃恢复；0.4.2 三次真实自动成功与失败去重测试边界不变。
- **0.5.0 的真实界面验证**：隔离 preview 装0.5.0后，实际 Plugins→重塑上下文标签
  有 enabled 与 autoSafety 两个 role=switch，以及四个输入（最后一个是
  pressureThresholdRatio 的百分比输入，初值80，min1 max100 step any/decimal）。
  点击实际 autoSafety 开关：enabled 仍true，autoSafety aria-checked=false，反馈
  「已保存，压力与溢出救生已暂停。」，隔离 profile patch 出现该 entry 的
  `autoSafety: false`（其他显式字段来自同一次表单写，不是新客户侧状态）。
  实际把阈值输入改成62.5并点保存：反馈「已保存，新参数对之后的轮次生效。」，
  patch 写 `pressureThresholdRatio: 0.625`；刷新页面再打开标签仍看到
  autoSafety=false、阈值62.5。随后经 UI 阈值设回80保存、autoSafety 点回true：
  页面显示 true/true 与80，patch 的 reshape entry 整体消失恢复默认。截图
  `.preview/shot-0.5.0-reshape-controls.png`、`.preview/shot-0.5.0-live-safety-saved.png`。
  这里实测的是真实 UI/保存/持久化/恢复；跨 engine 热读取由下面的确定性集成测试证明。
- **0.5.0 真实默认轮**：恢复默认配置后通过可见 preview 发一条无工具短轮，turn 10
  在2秒内完成；trace 一行 `turn-stopping/compacted/ok`，elapsedMs1147、startSeq1541、
  endSeq1546、shadowedNodes4、shadowedTokens191、surfaceTokensBefore14078、
  surfaceTokensAfter14047、strategy structured、attempts1；第二 engine 仍
  skipped/claimed_by_other_engine/0ms。session snapshot 自
  `p11-session-after-turn9-devlib-doc.jsonl`（1536行）到
  `.preview/p11-session-after-turn10-reshape050.jsonl`（1555行），旧1536行逐字节前缀
  不变；UI为10轮183步、3%，截图 `.preview/shot-0.5.0-turn10-auto-compact.png`。
  该轮完全无工具，P11源文件在23:20后无修改。fresh trace
  `.preview/reshape-trace-ui-0.5.0.ndjson`；先前0.4.2证据文件保留不覆盖。
- **测试/边界**：新增集成和客户端测试后 `npm.cmd test` 81/81、typecheck 和 pack
  退出0。真实0.5.0只证明 UI控制、保存、刷新保持、恢复默认与默认轮末成功；没有
  通过新 UI 降阈值后让真实 pressure 路径触发，也没有真实 overflow/模型切换失败，
  这些仍列在下方“仍未证明”。单元测试用真实 volatile refs 驱动宿主与隔离 preset
  engine，能证明阈值/autoSafety实时改变下一次压力检查，不等同线上 provider 实机
  故障验收。

### 0.11.0 简化控制页操作：渐进披露、即点即存与一键恢复（2026-12-19）

- **用户要求与范围**：日常操作不必理解或保存六个参数。`src/client.js` 是唯一产品
  代码改动；`src/config.ts`/schema/volatile、engine、选区、摘要请求与提示/预算、
  transaction、control/snapshot、preset 和持久化形状均未改。版本0.11.0与双语字典、
  CSS、测试、README/HANDOFF/DESIGN及发布检查随之更新；0.10.0的引擎与故障证据原样保留。
- **日常使用**：顶部「当前生效」概览仍只读 accepted；其下 card 保留两开关
  `enabled`、`autoSafety`，另把 `compressionLevel` 下拉提上来并改名为摘要保留程度
  （保留更多细节 / 均衡（推荐）/ 更精简）。两开关和下拉选一次即 `form.set` 保存：
  枚举写成功后概览与反馈更新、无 dirty 草稿、无需按保存；失败/拒绝不改 accepted。
  三个控件共享原操作锁、aliveRef 与 aria 焦点语义。高级草稿未保存时下拉不可切换，
  页面显示「先保存或放弃修改」提示，保留草稿和已保存值，避免竞态覆盖。
- **高级参数**：其余五项（`summaryBudgetMode`、`maxOutputTokens`、`timeoutMs`、
  `maxRepairAttempts`、`pressureThresholdRatio`）放在原生 `<details>`里，默认
  `open:false`，由带键盘焦点的 summary 展开；同页 rerender 保留用户展开态，重挂载
  回到折叠。内部沿用带单位两列响应式表单、`toDraft/validateDraft`、dirty徽标、
  错误字段聚焦、`form.mutate` 只写变化项、`Ctrl/⌘+S`、还原修改与 beforeunload。
  `compressionLevel` 仍留 FIELD_SPECS/toDraft 但不再渲染第二个重复控件，所以保存
  高级草稿不会覆盖快速档位；`data-reshape-action="save/discard/defaults"`、
  `data-reshape-control`、`data-reshape-setting` 等定位/ARIA 保留。
- **一键恢复**：「恢复推荐设置并保存」改为一次按钮动作，从 accepted 差异生成六推荐
  参数及 `enabled=true`/`autoSafety=true` 的所有 set ops，只做一次 `form.mutate`。
  成功清草稿/错误并提示已恢复；宿主拒绝则已保存值不变、可重试，已推荐时按钮禁用。
  不再是旧版“只填草稿、用户再按保存”的两步路径；测试覆盖了全自定义/两开关均关闭、
  仅部分差异、拒绝后重试、同态不空写/无重复、busy 焦点与卸载保护。
- **回归**：`npm.cmd test` **108/108**；修改旧客户端断言（折叠位置不含重复压缩下拉、
  即点即存无草稿、推荐恢复为一次 mutate）并新增客户端用例验证草稿优先、拒绝/重试、
  两开关恢复；typecheck、clean build、pack、发布包检查通过（最终包记录见交付文件）。
  最终包隔离 preview 重装后真实 Chrome 验收 **15 阶段**：
  `UX_0_11_0_OK phases=15 relevantBrowserErrors=0 ignoredPreExisting404s=0 dialogs=1`。
  报告 `.preview/qa-0.11.0/ux-0.11.0-verification.json`；截图含默认折叠
  `ux-0.11.0-controls-collapsed.png`、展开 `...controls.png`、草稿阻止提示
  `...live-select-blocked-by-draft.png`、一步选择 `...compression-one-step.png`。
  实测默认折叠整页高度≤视口（887px viewport）、无水平溢出；真实枚举一次选择后
  dirty=null、Save disabled、patch有`compressionLevel:deep`且 reload 保持；
  草稿4096时快速选不写盘并显示说明；展开高级改 budget 保存仍只写该枚举且保留
  live档位；改阈值保存/焦点/重载保持；关闭两开关后真实点击恢复一次后六参数=推荐、
  两开关on、dirty=null、profile patch SHA256精确回到
  `5E27D87D9FABBD4456C029C0BD8E44DCE6A9786B92FB8268244608D56C900D37`；
  beforeunload真实对话框、开关off/on焦点保持、离开/重挂载/375px单列均通过。
- **范围限制**：此次只在隔离preview以默认真实profile配置做控制页交互验收，未向
  模型发送新聊天或新的故障请求（无fault provider/env）；所以不把0.10.0脚本化
  provider故障/恢复证据重称为生产故障或真实计费，也没有新增desktop安装/共存结论。
  0.10.0的旧tgz/交付/故障证据保留，仅新增0.11.0包与记录。

### 0.10.0 真实故障、安全边界与事务中断验收（2026-12-19）

- **范围与不变量**：用户指出上一版还把失败/取消、overflow/模型切换、默认压力等列为
  未实机。本轮不改 `src/` 运行时、公式、schema、选区、提示或事务，只升级版本/文档/
  client manifest 断言并补证据和最终包复验；106 项确定性测试全部保留。
- **方法**：在隔离 `.preview/dsh-home` 的 `preview` 安装 `reshape-fault-provider`
  私有测试 bundle，它只通过公开 `ctx.llm.registerAdapter` 提供 `fault-lab` 路由。
  受控的 ordinary/tool/overflow/summary 响应、延迟、错误与 usage 是脚本输入；
  Chrome 真实 composer/模型菜单/Stop、DSH agent loop、token meter、重试、compaction
  engine、append-only session 都是真实安装版。usage 是适配器按序列化字符的估算，
  不是外部计费；synthetic contextWindow（120k/100k/300k/90k）只用于触发边界。
  原始 trace/calls 先硬链接冻结，再从解码 DSH session 验证持久效果；报告不选 warmup
  或取消过早的探针。未写真实 desktop/profile。
- **七条主场景**（`real-fault-report.json`，SHA256 `ee6fa6ff...4cc5`）：
  1. `session-d9d7407e...` 自动摘要有合法当前轮选区，structured 与 fallback 的受控
     SERVER 失败均到达真实轮末外层；trace `failed/summary_failed`，auto/balanced，
     source2531,target380,effective3072,configured8192，compaction/end 记两者失败，turn/end completed且没
     replacement。provider 错误不会破坏普通回复。
  2. `session-e24c6ac1...` 真实配置 timeoutMs1500；摘要调用延迟，被本次 signal 中止，
     trace `failed/timeout`（六字段 auto/balanced/source2533/target380/eff3072/cfg8192），持久只有
     start→error end，没有 summary/replace，turn仍 completed。
  3. `session-f7d9ae42...` 发往真实 driver 的摘要调用 seq15 已开始，CDP 等到 UI“正在压缩”
     后 221ms 点击真实 aria `停止生成`；trace `failed/cancelled`（auto/balanced/source2544/target382），
     compaction/end error，turn/end `aborted/user`。更早取消（start前）只 skipped，不计。
  4. `session-dd36fcbd...` 真实工具调用/读结果后的下一请求返回 CONTEXT_WINDOW_EXCEEDED；
     driver 触发一次 structured 当前轮压缩，再自动发重试请求；最终 assistant seq30 与
     turn/end completed，之后轮末也成功。trace `context-overflow compacted ok`，
     source16677,target1536,eff4170,cfg8192，摘要 range8–19，后续 range25–30。
  5. `session-9d2f29b7...` 用默认 ratio0.8；120k 路由保留1024输出与默认65536 headroom，
     阈值53440。220084字符长输入+真实 read 输出使实际 meter 到78516；pre-step
     `pressure compacted ok`，source127851,target1536,eff8192,cfg8192，after15571,
     `belowThreshold:true`，第二步 assistant seq28 正常回复，随后轮末也提交。
  6. `session-caca8618...` 先把高上下文留在未压缩旧 turn，再从真实模型菜单选90k
     `fault-tiny`。新轮 pre-step 实测48525≥23440，但新轮只有用户消息，没有合法当前轮
     选区；真实 UI 报 MODEL_SWITCH_COMPACTION_FAILED，持久 turn/end error，未调用新模型。
     **这是安全拒绝**；真实菜单只在轮间切换，没有证明合法同轮 model-switch 摘要 provider
     失败，也没有证明成功切换。
  7. `session-bcc0aadd...` 自动 structured+fallback 失败后 turn 正常完成；真实 `/compact`
     选到完整最新 turn，又独立尝试两路均失败。manual trace `failed/summary_failed` 六字段
     auto/balanced/source2517/target378/eff3072/cfg8192，两条 error end、无 summary/replace。
     自动/manual 的失败原因字段正确；manual UI 文案只显示“could not produce a useful
     summary”，较泛化，属继承的显示局限，不阻塞或破坏原 turn。
- **真实硬杀恢复**（`recovery-report.json`，SHA256 `f59497...406a`）：主证据冻结后
  冷拷 `.preview/dsh-home` 到一次性 `.preview/recovery-home`，只把副本 timeoutMs 改
  60000，使用本地 fault-lab 正常 structured 延迟30秒。真实简单轮的自动摘要进入
  `compaction/start` seq19 且磁盘快照确认后才挂起；经42531确认 listener PID23704
  属于本隔离实例，再 `Stop-Process -Force`（无优雅关闭）。杀后原始 zstd 与杀前 hash
  相同。重启打开旧会话显示 interrupted，磁盘仅新增 turn/end interrupted seq20 与
  session/end-seed seq21；未补 fake end/summary，原文仍在。第一次新短轮因固定 synthetic
  summary 比极小原文大被正确拒绝（summary_not_smaller）；更长的新轮随后真实 structured
  成功，compaction id 新、range38–39，turn/end completed。旧记录前缀逐字节保留，无
  旧compaction恢复/回滚或第二次摘要调用。限制：只测稳定 start-only，不测同步
  summary→replace→end commit 窗口竞态，不是外部服务恰好一次计费证明。
- **共存边界**：只读核对安装版 Cordis/DSH：同 isolate 域第二个 `compaction` provider
  因重复 service 注册失败且不会覆盖第一个；不同 isolate 域可各提供实例（Web 本身根层+
  各 preset 如此）。这不等于另一完整自动压缩插件可与 reshape 同会话安全互操作；
  当前**不支持、未做功能级验收**，不要与 billion-context 等直接叠加。本轮未拿
  `fault-lab` LLM adapter 冒充第二 compression provider，也未改共享 preview 来测双挂。
- **发布证据**：真实故障报告保存 frozen raw trace/provider calls、七份解码 session、
  真实 UI 错误 JSON/PNG、手动失败截图与所有文件 SHA256；恢复报告另存杀前/后原始 zstd、
  修复/续行解码与实际 UI/截图。`npm.cmd run verify` 建最终 0.10.0 新包并在隔离 preview
  重装后，13阶段浏览器验收通过；旧0.9.0 tgz保留不动。最终字节/SHA/安装记录见
  `.preview/main-0.10.0-delivery.json`，其中如实列脚本 provider 和未支持边界。

### 0.9.0 失败/取消预算诊断、工程门禁与真实provider小样本（2026-12-19）

- **缺陷与修复**：0.8.0成功observation有六预算字段，失败/取消则没有；用户要求先修
  缺陷并继续开发。定位后选观察者侧信道而不是错误cause：primary失败→fallback覆盖、
  manual错误被包装、事务可能换错、超时/父取消无SummaryResult。`createStructuredSummary`
  和`createTextFallbackOutcome` 在resolveCallRoute成功之后、首次provider调用之前
  `notifyBudget`；并发/回收靠每次尝试signal作WeakMap key。`engine.ts`三catch从
  signal找最后plan。观察者 async rejection 被丢弃、同步throw被忽略、plan冻结。
  语义边界：通知前失败不带字段（例如no_route），字段是已选定计划而非provider收件
  证明。没有改请求/预算/模式/提示/schema/选区/错误类/事务/成功trace。
- **回归**：`npm.cmd test` 106/106、`npm.cmd run typecheck`、`npm.cmd run verify`通过。
  新增5项、扩展多个失败边界；独立审查未发现P0/P1，其3个低严重度发现均修复。
  旧0.8.0tgz实现对照下8项失败，同步throw用例属回归保护而非旧实现判别。
  build删除lib后重建；clean/typecheck/test/pack/发布包检查及CI见README。
  0字节`6.6`已确认并从工作区删除；旧`dist/dsh-reshape-context-0.8.0.tgz`保留。
- **真实provider预算/质量小样本**：最终0.9.0包构建之前，在隔离preview原安装的0.8.0
  包上运行（0.9.0只改诊断观察者、门禁、版本/文档；预算与请求路径相同）。
  同固定交接资料，四档均成功：auto/light source2488,target622,effective3072,
  output1426,chars2782,22/22; auto/balanced 8829,1324,3072,1196,2291,22/22;
  auto/deep 39448,768,8192,651,1244,16/22; fixed/balanced 5977,897,8192,1430,2819,22/22。
  本次deep漏AuditEnvelopeV7/4100/重试与退避/旧snapshot/shadow；3/4曾json_repair/2
  后成功。usage是最终成功调用，首次失败成本不在其中。auto在39448时8192是真实弹性
  证据；输出/软目标比2.29/0.90/0.85/1.59显示软指导波动。**不是严格AB**：同用户资料
  但assistant终稿与推理不同导致source不配对、每档仅1次、单模型、22项仅词面匹配；
  不能推出普遍档位排名或质量/费用结论。一个ACK-only探针 excluded。完整
  `.preview/qa-0.9.0/benchmark-0.9.0.json`及`summary-*.txt`，trace
  `.preview/reshape-trace-bench-0.9.0.ndjson`，隔离prompt
  `.preview/bench-0.9.0-prompt.txt`。基准后停旧preview并从备份恢复隔离baseline patch
  为SHA256 `5E27...0D37`。没有触碰真实desktop。
- **最终包验收**：在隔离 `.preview/dsh-home` 的 `preview` 安装最终0.9.0 tgz 后，
  改版13阶段浏览器验收通过，真实浏览器相关错误为0；报告
  `.preview/qa-0.9.0/ux-0.9.0-verification.json`，截图同目录，原始日志
  `.preview/main-0.9.0-final-ux.log`。这一轮只验证控制/配置面，不重复向模型发消息。
  最终tgz、SHA256、字节数、测试计数、隔离安装与运行hash记录于
  `.preview/main-0.9.0-delivery.json`。**没有实机故意触发真实provider失败/取消**；
  它们仍只由确定性回归覆盖。真实desktop未安装/未写入。

### 0.8.0 自适应预算、压缩档位、真实13阶段与真实自动轮末（2026-12-19）

- **只改 policy/配置/控制页并共享给所有 engine**：新增 `src/summary-policy.ts`；
  `config.ts` 两个枚举是 `.volatile()`，默认 `auto/balanced`，Host与5个preset
  补丁和生成器显式带默认。`control.ts` 快照、`engine.currentConfig()` 已随全快照
  继承，无需第二状态。`summarize.ts` 新 `estimateSummarySourceTokens` 和
  `createTextFallbackOutcome`；primary/repair/fallback同一plan，实际请求使用
  `plan.effectiveMaxOutputTokens`；`diagnostics.ts`/成功trace加模式、档位、source/
  target/effective/configured。客户端仅加两个choice（原生select、统一草稿/校验/
  保存/默认值/busy失焦保护）和两个已保存概览chip及双语文案；未改slot或旧交互。
- **设计取舍**：档位只改软提示，硬cap不变；大原文按 `min(ceiling,max(3072,
  ceil(source/4)))` 增长（0→3072,12288→3072,16000→4000,32768→8192，用户ceiling
  始终优先）。取token meter与字符/2保守floor的较大值，官方README明确固定4字符
  启发式低估CJK；此floor不是计费精确值且只影响输出上限。目标比例25/15/8%与
  max2048/1536/768还要夹到原文60%和eff；fixed精确配置且完全兼容旧行为。
- **真实浏览器**：在隔离preview安装本轮0.8.0 tgz后，
  `.preview/verify-ui-0.8.0.mjs` 全过13阶段：`UX_0_8_0_OK phases=13
  relevantBrowserErrors=0`（工具既有的404由脚本按清单忽略，精确计数见JSON）；
  日志 `.preview/main-0.8.0-final-ux.log`，JSON `.preview/qa-0.8.0/ux-0.8.0-verification.json`。
  两个真实select选项精确为自动/固定与保留细节/均衡（推荐）/极简；默认
  auto/balanced，草稿fixed/deep不改变overview，真实Host保存后patch两值并在
  保存阈值+reload后保持；恢复推荐值只填草稿（fixed/deep保存后overview仍旧），
  再次Ctrl+S恢复默认且patch hash精确回到原基线。原数字校验/焦点/保存和开关busy/
  beforeunload/re-enter全保留；真实<select>在busy时aria-disabled但disabled=false，
  保存busy有aria-busy/change被锁，switch busy时不设select aria-busy但与number同
  readOnly/操作锁等效保护。375×800单列、select宽>250、无横溢；另600/601（容器
  557单列）/800/1024（容器659两列）无横溢。桌面1085×887保存按钮仍在首屏。
- **真实provider自动预算**：13阶段验收后patch已回基线，在同一preview发送一条
  约2500汉字、明确不调用工具的技术备忘请求。最终安装包上的turn15真实自动轮末成功：
  `event:attempt, outcome:compacted, trigger:turn-stopping, turn:15, strategy:structured,
  attempts:1, elapsedMs:1164, shadowedNodes:3, startSeq:1860,endSeq:1864,
  shadowedTokens:1211, surfaceTokensBefore:17047, surfaceTokensAfter:16051,
  summaryBudgetMode:auto, compressionLevel:balanced, sourceTokensEstimated:2434,
  summaryTargetTokens:365, summaryEffectiveMaxTokens:3072,
  summaryConfiguredMaxTokens:8192`。另一engine为0ms claimed_by_other_engine。
  解码`.preview/session-0.8.0-final-after-turn15.jsonl`（1873行，1069帧）
  可见seq1868 `compaction/summary`: maxTokens3072, outputTokens250,inputTokens2511,
  shadowedTokenCount1211, provider deepseek-official/model deepseek-flash；
  同会话旧版安装的seq1831是maxTokens8192/output92。早先候选包上的turn14
  自动成功（source2073→target311→effective3072，seq1850/output177）仍保留于
  `.preview/session-0.8.0-after-turn14.jsonl`。这证明新decision进入真实provider
  请求并成功提交，不只是UI文案。完整trace
  `.preview/reshape-trace-ui-0.8.0-final.ndjson`（候选包旧trace另存）；
  raw session仅隔离preview。真实桌面profile未安装/未写。
- **验收边界**：真实provider只跑auto/balanced；fixed和light/deep由合成集成及
  配置保存路径验证maxTokens/prompt差异，没有对四组合逐一做线上质感、实际压缩比、
  费用或截断率对比，不把软目标说成保证。成功trace才统一记budget字段；失败路径
  没统一带这六字段（这是后续诊断改进点，不影响已记录的真实成功或参数）。
  overflow重试/模型切换失败/默认0.8下自然跨压力阈值/事务中断/与其它压缩插件
  共存/真实desktop安装仍未从此前状态推进。没有新增Host状态投影或遥测。

### 0.7.0 独立设置页、主侧栏入口与响应式优化（2026-12-19）

- **只读核对主侧栏契约**：真实桌面 DSH 0.3.0-rc.4 的 Cordis Inspect 显示
  `sidebar.panellist` occupants：插件(dsh-market/plugins, order0)、插件市场
  (dsh-market,1)、自媒体工作台(media-desk,5)、自动化任务(schedules,10)、
  上下文洞察(dsh-context,20)、代码评审(forge-review,20)。每个列表项 id 选择
  `main` 同 key 的中央面板。真实 dsh-context client 源码印证：main key/id 同名，
  sidebar label thunk 读本地化 `ov.title`，图标由组件接收 size。只读，没有在真实
  desktop 点击、安装或改 profile。
- **实现**：`src/client.js` 0.7.0 新增 `PANEL_ID='reshape-context'`、`main` 注册
  (`key=PANEL_ID, locale=NS, inject:face`, `ReshapeMainPanel`) 与
  `sidebar.panellist` 注册 (`id=PANEL_ID, order30, label:()=>t('navTitle'),
  locale=NS`, `SidebarIcon`)；SidebarIcon 为 host size自适应(实测16，缺省20)的
  currentColor 两路径SVG；移除 BundleConfigView/plugins.bundle.config。
  `settings.section`和`conversation.input.left`保留，同 whileServed 共四项、dispose4。
  `.dsh-reshape-main`自管滚动，内层960px居中；独立页的header/title22px，桌面内容根宽
  721、高952，首屏 save 按钮底712<887，至少一屏能完成修改保存。
- **插件描述页分离的实机证据**：真实隔离 preview 中从对话页出发没有任何
  `.dsh-reshape-page`；到插件→已安装列表打开v0.7.0描述页，版本/包名/README可见，
  `meta.description`显示新侧栏入口指引，但 `.dsh-reshape-page,[data-reshape-main-panel]`
  数量0、`.dsh-reshape-form,.dsh-reshape-switch,.dsh-reshape-input`数量0、4个配置
  input数量0，也不占任何catalog `[role=tab]`。截图
  `.preview/qa-0.7.0/ux-0.7.0-description-only.png`。
- **真实侧栏入口与完整回归**：`verify-ui-0.7.0.mjs` 在最终0.7.0候选包的隔离 preview
  (1085×887)通过12阶段，`UX_0_7_0_OK phases=12 relevantBrowserErrors=0
  ignoredPreExisting404s=15 dialogs=1`，日志 `.preview/main-0.7.0-final-ux.log`，
  JSON `.preview/qa-0.7.0/ux-0.7.0-verification.json`（含entryEvidence、
  descriptionPage、responsive）。侧栏行文字/可访问名都是「重塑上下文」，
  aria-current初始null、点击后`page`且父行激活；顺序在自动化任务与更多之间；
  icon16×16两currentColor路径；真实点击后只有一个标题、一个root且位于
  `[data-reshape-main-panel]`，主列overflow auto。原9阶段全部保留：
  两列/单位/`当前生效`默认、12.5非法聚焦与还原、62.5保存busy/焦点、真实reload保存
  保持、恢复推荐值、Ctrl+S回默认、native beforeunload、开关关/开busy/焦点/persistence。
  新增两阶段：离开main→插件页时root/main均卸载但sidebar注册仍在，返回后从共享快照
  重建(default80、clean、无陈旧反馈)；375×800设备模拟下真实容器查询为单列、
  输入宽>250、root/main无横向溢出，清除模拟后1085×887恢复两列。初始候选的
  `@container`因根未建查询容器而不生效（375px仍两列138px），已用
  `container-type:inline-size`和阈值600修正并加入CSS回归断言。
- **测试/边界**：最终`npm.cmd test` **86/86**、typecheck/pack exit0；新增1项SidebarIcon
  回归，扩展四槽位/无bundle/无catalog断言与CSS响应式断言。没有引擎/配置/Host状态
  改动，所以未重发真实模型turn；0.6.0真实turn13证据仍有效。另实机打开账号菜单→
  设置，设置对话框nav仍有「重塑上下文」；点击后 dialog 内真实出现完整设置页
  (title/默认概览，root在dialog内；其宽559触发新容器查询单列，截图
  `.preview/main-0.7.0-settings-section.png`)，关闭并reload回对话页后输入栏
  `role=switch`「自动检查点 开」仍为checked=true、aria-label=自动检查点，侧栏入口仍在。
  当前未验收边界仍是overflow重试/模型切换失败/provider取消超时、默认0.8自然跨阈值、
  事务中断恢复、与其它压缩插件共存。真实desktop/profile未安装未写入。

### 0.6.1 标准插件入口复验（2026-12-18 深夜）

- **只读对照桌面安装**：实际桌面 DSH 0.3.0-rc.4 的 Cordis Inspect（未改真实页面或
  profile）说明 `plugins.tab` 是由已安装页渲染在
  Installed 后面，例如市场/发现目录；实际桌面已安装的 `dshmarket` 用它做市场，
  `dsh-context` 配置走 `plugins.bundle.config` 且 key=`dsh-context`，
  `billion-context` 用 `settings.section`+`plugins.bundle.config`。当前桌面无
  `settings.plugins.tab`。结论是 reshape 把一个设置页错误当成目录标签展示，
  不是 DSH 插件加载失败；已安装列表本身一直有它。
- **修订**：`src/client.js` 删除 `plugins.tab` 注册，保留 `plugins.bundle.config`
  （key `dsh-reshape-context`，`view:'page'` 才渲染完整页）、`settings.section`
  （id `reshape-context`，order25）和 `conversation.input.left`。测试锁三注册、
  无 plugins.tab、清理 dispose=3；版本0.6.1，85项测试/typecheck均通过。
  `locale/{zh,en}.json` 的 `meta.description` 增加准确入口指引（列表/详情可见）。
- **隔离 preview（0.6.1 候选，DSH_HOME=.preview/dsh-home，profile preview）**：
  真实 `插件 → 已安装插件` 列表有按钮文字「重塑上下文」、aria-label
  「查看 重塑上下文」，`role=tab` 中不再出现该名称。点击该行打开标准 bundle 页：
  可见包图标、名称、版本 v0.6.1、包名、说明、README 与 `BundleConfigView` 的完整
  `.dsh-reshape-page`（默认概览三项已开启/开启/80%）；它不是 summary 空节点。
  控制页在说明/README 下方，真实 `scrollIntoView` 后首屏仍为完整控件且原9阶段回归
  全过：概览/两列/单位、非法聚焦、62.5%保存、真实Page.reload后仍62.5、恢复推荐值
  后真实Ctrl+S恢复默认与patch基线、native beforeunload、autoSafety关/开焦点与恢复。
  `UX_0_6_1_OK phases=9 relevantBrowserErrors=0 ignoredPreExisting404s=9 dialogs=1`，
  patch SHA回到 `5E27D87D…C900D37`。截图
  `.preview/entry-0.6.1-installed-detail-top.png`（点击后的标准插件页，含页头）、
  `.preview/entry-0.6.1-control-via-installed-page.png`（同一页面滚到控制面板）、
  `.preview/qa-0.6.1/ux-0.6.1-controls.png` 等；日志
  `.preview/entry-0.6.1-ux-verification.log`、报告
  `.preview/qa-0.6.1/ux-0.6.1-verification.json` 含 `entryEvidence`。
- **次入口实证**：真实浏览器从账号菜单→设置打开设置对话框，其 nav 中有
  「重塑上下文」；点击后 `.dsh-reshape-page` 在 dialog 内，标题/默认概览与主入口
  一致（截图 `.preview/entry-0.6.1-settings-section.png`）。对话页输入栏仍显示
  「自动检查点 开」开关。两个次入口共享同一 config form，未新增状态源。
- **边界**：0.6.1只改入口和显示说明，无引擎/配置语义改动，所以没有重发模型轮；
  0.6.0的真实turn13与全部引擎证据继续有效。没有修改真实 desktop/profile（仅只读
  查询 Cordis Inspect 与已安装包源码）。没做桌面端真实人工点击安装验收；只在隔离
  preview 的真实浏览器用实际 Host 数据验收。

### 0.6.0 控制页打磨、隔离 preview 操作复验与真实 turn 13（2026-12-18 深晚）

- **范围/基线**：只改 `src/client.js`、客户端测试与文档；`src/engine.ts`、`config.ts`、
  `control.ts`、schema、volatile 字段、Host 写入和 compaction 事务未改。基线审计的
  `.preview/ux-before-0.5.0.png` 是 1085×887 视口下的旧页：内容高1041、保存主按钮在
  折叠线下，四个参数单列、无单位/无生效概览/无未保存提示/无推荐默认值/无键盘保存。
  0.6.0实现仍不提供最近一次压缩状态/失败原因/token，不新增 Host 状态投影/Remote。
- **真实页面验收（不是 mock）**：只在隔离 preview（端口42531、Chrome CDP9341、
  `.preview/dsh-home`、profile preview）用 `.preview/verify-ui-0.6.0.mjs` 操作最终
  运行时。脚本通过 CDP 的 Runtime.evaluate 设置 React 受控输入并 click()/focus()，
  Ctrl+S 用 `Input.dispatchKeyEvent` 的真实修改键事件；读取 preview profile 自己的
  `cordis.patch.yml`，只在验收中暂时改它，最后恢复并校验 SHA。结果
  `.preview/ux-0.6.0-verification.json`（`ok:true`、9个phase）与
  `.preview/ux-0.6.0-verification.log`（`UX_0_6_0_OK ... relevantBrowserErrors=0`）。
- **布局/状态实测**：页面宽约714；四字段 grid 两列 `330.26px 330.27px`，单位
  tokens/毫秒/次/%；首屏「当前生效」读到自动检查点已开启、压力救生已开启、阈值80%；
  未编辑时三按钮均 disabled、输入值8192/60000/1/80；基线整页高928（下方仍有行为与
  边界），保存按钮 y806–836、底边在887视口内。最终把反馈与未保存徽标收进动作区
  下方两行后，`defaultsDone`/`dirtyBadge`/错误通用提示都能在首屏看到；截图
  `.preview/ux-0.6.0-controls.png`、`ux-0.6.0-defaults-staged.png`、
  `ux-0.6.0-invalid-focus.png`。此前仅改善视觉但反馈仍在折叠线下的中间截图已用最终
  版覆盖，不把它当最终证据。
- **校验/草稿**：输入 maxOutputTokens=`12.5` 后保存：`aria-invalid` 只有该 input、
  document.activeElement 的 id 以 `-maxOutputTokens` 结尾、字段下出现「请输入整数。」、
  底部出现「请先修正标红的字段再保存。」且 patch 完全未写；「还原修改」恢复8192、
  清除错误/脏状态且不发写请求。非法字符是 number input 的边界，非数值解析由同一
  validateDraft 合成测试覆盖。主机拒绝/抛错保留草稿路径由 fake React/假 form 单测覆盖，
  真实浏览器只走成功 Host。
- **真实保存/忙碌焦点**：把 pressureThresholdRatio 改62.5并聚焦点保存，MutationObserver
  捕获在途 DOM：active=`save`、save.disabled=false、aria-disabled=true、
  aria-busy=true、文字「保存中…」，四个 input readOnly=true 且 disabled=false，两开关
  disabled=false 且 aria-disabled=true，页面 root aria-busy=true；响应后 overview
  阈值变62.5%、patch 出现 `pressureThresholdRatio: 0.625`。同一阶段直接快速复用
  保存/切换在途的第二次保存/切换由新增单测的双击同步调用证明被忽略；真实浏览器
  验证单次保存与忙碌期的 DOM 语义（只产生一条 patch 结果）。保存62.5%后真实
  `Page.reload` 再打开标签，概览仍是62.5%、输入仍62.5、dirty清除，证明刷新保持
  本次新页面的真实保存（不是只读 patch）。
  随后「恢复推荐值」只把四字段填8192/60000/1/80、dirty徽标仍在、overview仍是已保存的
  62.5%，并显示「已填入推荐值…」；焦点在动作区后用真实 Ctrl+S，MutationObserver
  仍见 save 聚焦/aria-busy/原生 disabled=false，成功后 overview80%、dirty清除、patch
  与该包运行前 SHA=`5E27D87D…C900D37` 完全一致（reshape entry整体消失）。真实
  buttons/toggles 在途无原生 disable 导致失焦；两开关同样记录 `active=autoSafety`、
  aria-disabled/busy、other开关同锁、输入readOnly。关掉再开分别显示暂停/开启成功文案、
  写 `autoSafety:false` 后恢复默认。
- **离开保护/浏览器错误**：dirty草稿（timeoutMs=45000）下发真实 `Page.reload`，收到原生
  `Page.javascriptDialogOpening type=beforeunload` 并 accept；重载后草稿丢弃、已存默认
  仍在、reshape patch回到基线。全程 Runtime.exceptionThrown/console.error 无 reshape
  相关异常；仅有6条页面原本就存在的旧会话 `/api/changes.summary?...` 404资源日志，
  未被脚本当成产品错误。0.6.0不改变取消/超时/事务提交，那些边界仍见下方仍未证明。
- **真实自动轮 turn 13**：在恢复默认、preview patch回到基线后，通过可见输入框发一条
  「只回复两个字：继续。不要调用任何工具。」的短轮（不是开发任务，不修改P11文件）。
  trace `.preview/reshape-trace-ui-0.6.0.ndjson` 的 turn13：outcome compacted/reason
  ok、elapsedMs657、startSeq1822、endSeq1827、shadowedNodes4、shadowedTokens174、
  surfaceTokensBefore15684→After15657、strategy structured/attempts1；第二engine
  outcome skipped/reason claimed_by_other_engine/elapsedMs0。session导出
  `.preview/p11-session-after-turn13-reshape060.jsonl` 为1836行/8774050 bytes，旧
  `.preview/p11-session-after-turn12-recall.jsonl` 1817行/8702420 bytes与其前缀
  **逐字节相等**。UI 13轮213步/3%，截图 `.preview/shot-0.6.0-turn13-auto-compact.png`。
  这次实跑是完成0.6.0客户端修改后的0.6.0 tgz；最后仅同步 README/HANDOFF/DESIGN、
  重打包并重装最终tgz，`lib/client.js`运行时代码未变（最终安装哈希见交付记录）。
- **测试/边界**：`npm.cmd test` 85/85、typecheck0、pack0；验证仍以 isolate 为主，
  没有触碰真实 desktop profile/65389。0.6.0只证明真实页面的上述交互/持久化/离开提示/
  自动轮末成功；没有新增真实 pressure、overflow、模型切换失败、取消/崩溃恢复证据，
  也没有 provider/model UI 或最近状态遥测。

**短轮执行的教训**：三轮实际用时 47s + 1m48s + 4m11s ≈ 6m46s（不含两次等审批间隙），
比第一轮 89-step 约 17 分钟短得多。turn 4/5 仍出现 smoke 断言自纠（搜索夹具、混合
方向/NULL 次序、重命名后列名等），UI 轮的 4m11s/36 步略超“约 25 步/4 分钟”的
自我约束；下次应把“实现”和“扩测试/文档”再拆，或先让 DSH 给短测试计划，避免边写
长断言边反复全量跑。正常任务一个 turn 只交一个可验收成果，不把所有要求塞进长轮。

仍未证明：

- 真实 provider 报告 over-capacity 后的自动重试（目前只有合成 `agent/request-error`
  payload / 假 stream 的 waterfall 测试，未让真实 provider 在运行中返回溢出错误）。
- 真实模型切换不足时的失败与恢复（`MODEL_SWITCH_COMPACTION_FAILED` 会拒绝本次切换，
  但 DSH pending selection 已持久化，旧路由只在 header/该 step 保留）。
- 默认 `0.8` 下长轮自然跨阈值的压力路径；turn 5/6 的实跑用了临时 `0.016`。
- 真实 DSH driver 在摘要流未响应取消时的 deadline/父取消集成（合成测试覆盖了
  engine 的提交前复查和 `AttemptRecord`）。
- compaction 事务中断后的崩溃恢复、`resume` 的复杂 surface、与其它压缩插件共存、
  以及真实 `desktop` profile 安装。

0.2.0 的真实 Web preset 4 轮已证明正常轮末闭环（含工具轮、旧 cp 不变、服务器
重启后继续）；0.3.0 的 turn 6 证明了 review 修复后的真实压力成功路径，但这不表示
v1 完成，也不表示默认配置已做足超长轮验收。`DESIGN.md` 里“P1 核心原型”不表示 v1。

诊断：在启动 DSH 前设 `$env:DSH_RESHAPE_TRACE_FILE = "$env:TEMP\reshape-trace.ndjson"`。
插件写 `engine-constructed`、`attempt`（outcome/reason/startSeq/endSeq/shadowedNodes/
耗时）。默认 DSH 日志可能看不到 info；当前正常一次自动压缩应可看到 trace 的
`compacted`（以及之后 session 上的 compaction 事件）。查 session 时 zstd 多帧可能
被 Node 的 zstdDecompressSync 截断，当时用完整 `zstd.exe -d` 解出 JSONL。

## 6. 建议的下一步（按优先级）

**此前额度阻塞已解除**：turn 2 的 402 保留为历史证据；随后 DSH 在会话内切入
`deepseek-official/deepseek-flash`，按短轮继续并已连续三次自动压缩成功（§5）。
原先要求优先补验的“0.4.1 自动轮末 + 旧 checkpoint 保留”已完成，不再挡下面各项。

**短轮运行约定（用户 2026-12-18 明确要求）**：不要让网页测试 DSH 一次对话跑太久，
否则调试 reshape 太耗时，也容易积累昂贵的长上下文。一个 turn 只给一个窄任务和
明确的不做项；先做文档/小接口/UI 等可验收成果，测试出问题先缩小夹具再全量跑。
turn 4 的 store-only 是 1m48s/9 步；turn 5 的 UI 接入 4m11s/36 步，仍略长，下一步
把实现与扩测试/README 再拆。不要把原“多列排序”整包重新发进一个长轮。

**0.10.0 已补上的优先项**：此前第1–3项要求的 overflow 重试、模型菜单小窗口切换拒绝、
默认0.8自然压力、失败/超时/真实Stop/manual失败和 start-only 硬杀恢复，都已在隔离
preview 以脚本化 `fault-lab` provider 实跑，见§5。它们不证明外部生产provider故障。
0.9.0 的观察者隔离与冻结边界见§3第26条；四档真实小样本只作探索，要得出质量/费用
结论仍需同source配对、更多样本和人工/语义评审。auto斜率/地板未调整。

1. **若要对生产 provider 下结论**：在独立、匿名、可丢弃且无真实用户数据的环境，
   对真正的限流/服务错误/取消/超时做受控演练并核对账单；本轮脚本化 wire 不能替代。
   不要故意破坏生产账号或真实 desktop 会话。
2. **可选确定性加固**：为恢复前缀枚举（仅start、start+summary、start+replace、+end）
   与 JSONL torn-tail 回放加确定性测试；若要精确验证 commit 竞态，用可注入持久层
   故障或合成日志，不在真实 profile 上薄窗杀进程。
3. **共存只按具体版本验收**：先定义第三方完整压缩插件的禁用/接管合同和同会话冲突
   测试，再谈支持；当前不同 isolate 服务实例可各有 provider，但 reshape 的跨实例
   认领只认识自己，不能假设能替别的自动策略去重。不要据本轮只读源码审查声称已
   实机验证 billion-context。
4. **控制页后续迭代**：0.4.0 已补对话内快捷开关（当时另加的插件页目录标签已在0.6.1移除），0.5.0 已补
   `autoSafety` 独立开关、`pressureThresholdRatio` 百分比输入与服务端 schema范围；
   0.6.0 已补生效概览、两列单位、未保存徽标、恢复推荐值、Ctrl/⌘+S、错误聚焦与
   保存/切换的焦点/重入/卸载/离开保护。0.7.0 已按用户确认改为左侧主侧栏
   `sidebar.panellist`→`main` 独立设置页，描述页只留文档，移除bundle config；新增
   currentColor图标与主列滚动/居中阅读宽度，修复并实测≤600px容器单列、离开/返回
   重建及设置弹窗/对话开关保留。目前仍缺最近一次尝试的状态/失败原因/token
   （需要 Host 状态投影/Remote 或会话 projection，别让 Client 直接猜）、
   provider/model 表单入口，以及更细的键盘/读屏回归（可考虑真实辅助技术测试）。
   阈值跨 engine 的下一压力检查已在合成集成中验证，真实调低后的 pressure 触发仍待
   实机验收。
   不要为控制页再加第二个宿主插件行（会产生 client-modules 冲突）；`auto` 仍固定
   false，轮末的真实历史保持当前轮范围。
5. 每次改完：`npm.cmd run typecheck` → `npm.cmd test` → `npm.cmd run verify`（干净
   构建、测试、pack和发布包检查；会写当前版本 dist）→ 在隔离 preview 重装并验证。
   若改 README/manifest，测试中 preset
   manifest 断言也要一起改。升级 DSH 时：先重生成 presets → 重新核对 vendor 快照
   （尤其 `region.ts` 的无条件 abort 提交 guard 是我们有意加的）→ 全套测试 →
   隔离 profile 验证 → 不直接动真实 desktop。

## 7. 新对话开场建议

把本文件贴给新对话或直接说：

> 请先读 `HANDOFF.md`、`README.md` 和 `DESIGN.md`，继续开发这个 DSH 插件。当前
> 0.11.0 只简化控制页：默认日常区为两开关+「摘要保留程度」下拉（选一次即保存，
> 无草稿/无需再点保存）；其余五项折叠在高级参数里，保留草稿/保存/Ctrl+S/校验/
> beforeunload；草稿未保存时快速档位不覆盖并有说明；「恢复推荐设置并保存」一次
> 原子 mutation 恢复六参数+两开关，拒绝可重试。测试108项，只改client/测试/文档/
> 版本，引擎/共享快照/schema/auto:false/选区/事务/预算诊断均保留。最终0.11.0包已做
> 隔离15阶段真实浏览器复验，报告与交付路径见§5和`.preview/main-0.11.0-delivery.json`。
> 0.10.0用本地脚本化fault-lab provider真实driver/Web/token meter的故障、Stop、
> overflow、默认压力、模型菜单拒绝和start-only硬杀恢复证据仍保留，但属于受控wire，
> 非生产provider故障/计费，且未验功能级共存或真实desktop。旧0.9真实小样本每档一次、
> 不配对，不能作质量排名。不要动真实desktop，不要和billion-context同装；继续时
> 保持短轮，一次只交一个窄成果。

当前工作区没有 `.git`（不要把“提交/回滚”当作已有流程）；保留本文件、README、
DESIGN、src、tests、presets、package 配置和 dist tgz 即可继续。
