> **历史快照：1.0.0-rc.1（2026-12-19）。** 本文件完整保留当时交接内容，只作追溯；其中“当前”“下一步”“最终验证”均描述 rc.1，不代表 rc.2。最新状态看根 [HANDOFF.md](../../HANDOFF.md)。旧版本内相对链接以当时根目录为准。

# HANDOFF — 1.0.0-rc.1 开发交接（归档原文）

**版本：1.0.0-rc.1（初始可发布候选，2026-12-19）**  
状态：初始发布候选已通过全量门禁、隔离真实云端摘要验收与浏览器验证；最终包身份、脱敏记录和本地 Git 版本管理在交付收尾。外部交付清单：`.preview/main-1.0.0-rc.1-delivery.json`。

先读根 [README.md](README.md)；按角色进入 [普通用户指南](docs/USER_GUIDE.md)、[协作开发指南](docs/DEVELOPER_GUIDE.md) 或 [AGENTS.md](AGENTS.md)。0.15.0 及以前的长篇历史见 [docs/archive](docs/archive/)。

## 1. 这轮为什么做

用户要求的下一阶段不是继续堆功能，而是达到“初始可用、可发布”：

1. 优化摘要定义；
2. 简化用户交互；
3. 压缩器以 DSH 原生云端模型为主，本地模型仅次要辅助；
4. 梳理文件结构与说明文档，让普通用户、协作开发者、AI 都快速上手；
5. 继续开发验证，达到候选后再进行版本管理。

基线是已验收的 `0.15.0`（144 项测试，最终包与隔离真实成功卡验收在 `.preview/qa-0.15.0/` 和 `.preview/main-0.15.0-delivery.json` 中）。本轮保留其事务安全、模式、只读检查器/召回与诊断，不改摘要 schema/budget 公式。

## 2. 已落地改动

### 2.1 摘要更贴近“接续工作”

- `src/checkpoint/instructions.ts`：新增交接目的/优先级/信息取舍规则。目标是给看不到原文的下一模型写“可执行、可核验的交接卡”；按目标/验收、约束、精确变更/符号、真实验证/错误、阻塞/下一步、后续决定/事实/未决问题排序；禁止寒暄、流水账、泛泛建议、重复和跨字段机械重复；数组满时不能删安全约束、阻塞、失败验证，也不能为短编造/漏事实。
- 结构化提示与 `buildCheckpointRepairPrompt` 都加入“不得为了短删约束/阻塞”与凭据禁令；修复仍只修 JSON、不重新总结/扩写。`src/vendor/dsh-compaction-basic/summarizer.ts` 的纯文本兜底 `COMPACTION_INSTRUCTION` 同步交接优先级、证据和凭据规则。
- `src/checkpoint/render.ts`：只输出有内容的栏目，空数组不再渲染标题或 `（无）` 占位；`goal`（空时占位）与 `status` 始终输出。旧会话已提交文本不改写，`TurnCheckpointV1` schema/版本/字段未变。
- `tests/checkpoint.test.ts`：更新空栏目渲染预期并新增提示目的/优先级/凭据/不得漏阻塞的断言。

### 2.2 默认路由：DSH 原生云优先

`src/summarize.ts` 的 `resolveSummaryRoute` 现为异步并执行：

1. 显式 `summarizationProvider` + `summarizationModel`（成对）最优先，可显式固定本地辅助路由；
2. 当前轮最后一个来自 `deepseek-official` / `deepseek-account` 且已注册的 assistant 回复来源；
3. DSH `agentDefaultModel.currentSelection()` 的原生云选择；
4. 请求头/agent options 中的原生云路由；
5. 已注册原生云 provider 的 flash 模型：`listModels` 公布优先，目录不可用/空时回退 `deepseek-flash`；
6. 没有原生云注册时才保留旧的最后回复/请求头/options 继承，兼容离线/嵌入环境。

新增导出 `NATIVE_CLOUD_PROVIDER_PRIORITY`、`DEFAULT_NATIVE_CLOUD_SUMMARY_MODEL`、`isNativeCloudProvider`；结构化摘要与文本兜底共用同一决策。`src/config.ts` 路由注释与 `src/index.ts` 导出已更新。

`tests/summarize.test.mjs` 新增 3 项路由测试：本地对话+已注册云仍选原生云、动态 flash 目录、显式 Strata 不被覆盖、默认 account 云选择保留、目录失败回退、仅 account、无云时兼容旧本地继承。

### 2.3 默认交互更轻

`src/client.js`：

- 设置页第一屏只保留三模式选择（推荐自动）、当前状态、恢复推荐；`autoSafety` 开关、摘要详略选择、五个数值参数的说明全部收进默认折叠的“高级设置（通常不用改）”，新增一段简短提示。原控件、data 钩子、即时保存/草稿优先级/错误路径保留，不是删功能。
- 会话检查器的“当前上下文”改成默认折叠的 `<details>`，summary 保留标题、节点/字符/压缩计数；展开仍有原节点内容。模式、最近尝试、对照仍可见。
- 中英导语/三模式说明缩短为普通用户语言；新增 `paramsTip` 等中英同步键。
- `tests/client-bundle.test.mjs` 新增首屏无重复详略/救生控件、它们在高级详情内、提示存在、上下文默认折叠的断言；manifest 版本改为 `1.0.0-rc.1`。

### 2.4 文档与仓库入口

- 旧 `README.md`、`DESIGN.md`、`HANDOFF.md`（约61/90/154KB）移动并改名为 `docs/archive/*-through-0.15.0.md`，顶部加历史快照提示；不删除历史证据。
- 新根 `README.md`：项目简介、最短隔离安装与使用、默认表、摘要定义、交互简化、隐私成本限制、读者文档地图。
- 新 `docs/USER_GUIDE.md`：普通用户完整交互、检查器解读、隐私/费用、本地模型定位、常见问题。
- 新 `docs/DEVELOPER_GUIDE.md`：命令、源码地图、修改路径、硬边界、真实浏览器验证套路、常见坑。
- 新 `DESIGN.md`：当前模块数据流、V1 schema、交接卡定义、云优先路由、预算、模式/事务、检查器 stateVersion 3、召回、配置/UI、验收限制。
- 新 `AGENTS.md`：AI 新会话最短规则、硬边界、命令、文件定位、本轮改动、交付清单。
- 新 `docs/README.md`：读者/任务导航与维护规则；新 `CHANGELOG.md`：1.0.0-rc.1 用户可见变化。
- `package.json#files` 包含新根指南/docs 当前三篇/AGENTS/CHANGELOG，不打包历史归档；`scripts/verify-release.mjs` 添加这些归档必须项与允许路径；根文档版本门禁增加 AGENTS/CHANGELOG。

### 2.5 真实默认云验收发现并修复的两个问题

这两项不是只靠单测发现的，是“不再显式配 Strata、走默认原生云”的真实隔离运行暴露的，均有回归测试：

1. **原生云适配器拒绝“最后的 system 指令”。** DSH 的 DeepSeek Messages serializer 要求 system update 前面有 user/tool-result turn；当前轮通常以 assistant 结束。此前结构化摘要和兜底都把指令作为末尾 `system`，在默认云第一轮尝试中直接失败（13 毫秒内、未发请求、上下文保留）。修复：`src/summarize.ts` 对 `deepseek-official`/`deepseek-account` 使用 **request-only user instruction**（与 Basic 的既有文本兜底信封一致，不加 durable source/id、不冒充用户任务）；显式 custom/local 路线继续用末尾 system，避免小本地模型把格式规则读成新任务。新增结构化/修复/文本兜底信封测试。
2. **原生云调用期间的上传水位被误判成 interrupt。** DeepSeek 适配器在 HTTP 2xx 后、消费 SSE 前追加 `session-log-deepseek/delivery-accepted`；它确实会落在 `compaction/start` 与 `compaction/summary` 之间。旧检查器把任何无表面操作的持久事件都当“无关事件”，把这次成功摘要标成 interrupted，之后只能从 end 兜底得到 `trigger=unknown`、无 elapsed/startedSeq。修复：`src/inspector.ts` 明确把该事件当作被动交付簿记忽略；`INSPECTOR_STATE_VERSION` 与 view `version` 从 2 升到 **3**，强制 DSH 从 committed log 重建之前误缓存的 v2 状态（只改函数不升版本会永远显示旧错误投影）。新增贯穿 start → delivery → summary → replace → end 的回归测试。

## 3. 最终验证证据

### 3.1 全量门禁

- `npm.cmd run verify` 退出 0：typecheck → 干净 build → 全部测试 → pack → verify-release 均通过。
- **150 tests / 150 pass / 0 fail / 0 skipped**。原基线与本轮新增的路由、信封、检查器折叠/版本、交互结构测试都包含在内。
- 最终 `.tgz` 字节数、SHA-256、归档文件数和独立重装 identity 以外部交付记录 `.preview/main-1.0.0-rc.1-delivery.json` 为准；包内文档不写自身哈希以免循环。完整门禁日志：`.preview/qa-1.0.0-rc.1/final-verify.log`。

### 3.2 真实隔离默认云一笔 + 自动摘要（非脚本化 provider）

- 环境仅为 Windows 的隔离 `.preview/dsh-home` + `preview` profile、端口42531及独立无头Chrome/CDP9341；真实 desktop（65389）和真实浏览器未操作。
- 验收 profile 的 `reshape-context-compaction` **已移除显式 `summarizationProvider` / `summarizationModel`**，mode auto、超时60s、其余推荐默认。DSH 已注册原生 `deepseek-official/deepseek-flash`。助手两段回复实际持久 provider/model 均为 `deepseek-official/deepseek-flash`。
- 第一次真实自动摘要（turn6）暴露并保留为原会话里的失败尝试：`summary_failed`，13ms，原上下文保留、没有新 summary/checkpoint。随后修复系统指令信封（§2.5），**未把失败说成通过**。
- 修复后的另一次真实只读任务（turn7）：读取工作区《应用开发经验.md》回答第1/6节标题、第3节兼容原则、验证口径限定。真实工具证据 + 最终回复 + 自动摘要全链路。
- 成功持久事件：seq187 `compaction/start` → seq188 `session-log-deepseek/delivery-accepted` → seq189 `compaction/summary` → seq190 `user/message` replace 检查点 → seq191 `compaction/end` → seq192 `turn/end`。
- trace：trigger `turn-stopping`，outcome `compacted`，strategy `structured`，attempts 1，reason ok，耗时1925ms。真实 summary provider/model `deepseek-official/deepseek-flash`；`maxTokens=3072`；usage input9696/output398/total20078/cacheRead9984；shadowed 5 nodes/1710 tokens；渲染摘要609字符。摘要 seq189、替换节点 seq190，`surfaceOp={op:'replace',startSeq:175,endSeq:185}`，旧前缀逐字未变（前172行到 seq170 对比一致）。
- 新交接卡 `cloud-summary-rendered.txt`：有【本轮目标】【本轮状态】【约束】【变化】【事实与来源】【验证】，**没有**空的【决定】【阻塞】【下一步】【未决问题】或 `（无）` 占位（`emptySectionPlaceholders=[]`）。它保留文件路径、节号和来源行，正确区分“读了文档”与“没有重跑文中的测试”，并把用户只读/不写文件/不运行命令的约束单列。质量证据只有这一个代表性只读任务，不外推到所有编码任务。
- 检查器真实 DOM 在 stateVersion 3 重放后显示：成功、`自动 / 救生 · 耗时 1923 ms · 摘要路由 deepseek-official / deepseek-flash · 摘要字数 609 · 遮罩 1710 tokens · 5 个节点`，usage 数字与持久事件一致，且没有 raw output/原始错误。

证据：`.preview/qa-1.0.0-rc.1/cloud-acceptance.json`（`pass=true`、`uiPass=true`、检查项/指标/事件序列）、`cloud-summary-rendered.txt`、`06-cloud-summary-inspector.png`；修复前真实失败尝试的只读提取为 `first-real-cloud-failure.json`（seq167 开始、seq168 以分类错误结束、期间无 summary/replace、turn正常结束、原上下文保留）。`accept-cloud-turn.mjs` 第一次跑时把“重载后检查器自动打开”当成默认，导致持久检查全部为 true 但脚本最终 pass=false；`verify-cloud-result-ui.mjs` 随后只读打开同一投影并验证 UI，**没有另发模型请求或改会话**。两个失败阶段都在记录里保留（`initialAutomationError` 等）。

### 3.3 简化交互的真实隔离浏览器检查

- `ui-acceptance.json` / `accept-ui.mjs`（独立隔离 domain）：设置页首屏 `advancedOpen=false`；首屏实际可见控件只有 `auto`、`manual`、`preview` 三个模式；compressionLevel 与 autoSafety 保留唯一一份，展开后可见且在高级区；折叠时控件不在可访问布局里。高级提示与“运行模式 · 自动”概览正确。
- 会话检查器 `details[data-reshape-current-context]` 默认 open=false，有 `summary` 标题“当前模型上下文”，展开后有节点文本；截图 `01-existing-session.png`、`02-settings-simple.png`、`03-settings-advanced-expanded.png`、`04-inspector-context-collapsed.png`、`05-inspector-context-expanded.png`。
- 最终候选 tgz 在隔离 profile 重装后另做 identity 与只读浏览器 smoke；结果和哈希在外部交付记录，不把旧0.15.0的截图/哈希当本轮证据。

### 3.4 脱敏与边界

- `.preview/qa-1.0.0-rc.1/` 为脱敏证据目录；预览浏览器 profile 放在其外（`.preview/chrome-profile-1.0.0-rc.1`），不进交付扫描范围；`.preview/`、`.gitignore` 和真凭据不进 tgz/git commit。
- 一次性 preview URL 的启动日志已从 UTF-16 转为脱敏文本，token 替换为占位；最终扫描只保存命中数/规则名，不输出 secret 值，要求命中0（占位符按规则安全忽略）。
- 最终身份/脱敏/版本管理结果在 `.preview/main-1.0.0-rc.1-delivery.json`。

## 4. 已知风险与仍未验收

- 初始可发布 ≠ 稳定完美：范围是 Windows + DSH0.3.0-rc.4 + 隔离网页 preview；跨平台、真实 desktop 安装、与其他完整压缩插件共存未验收。
- 真实成功证据只有一个短只读任务；摘要仍是有损软目标，没有统计性的质量排名，不能由单测推出“所有任务更好”。原生云 envelope 只实测了 `deepseek-official/deepseek-flash`；`deepseek-account` 只覆盖单测/路由分支。
- 默认云 fail-closed：原生云注册但不通/序列化失败时不会自动切本地；会保留原上下文并显示失败。此候选不承诺自动降级或跨 provider failover。
- 失败/超时/中断/取消仍主要靠确定性测试和早前受控故障证据；本轮额外遇到过一次真实的预发送序列化失败（§2.5），不是网络故障演练。不应说所有真实故障已覆盖。
- 凭据禁令只是模型指令，不是硬扫描/脱敏层；检查器只显示安全投影，不删除磁盘原文。真实会话不要把 secrets 送进模型。
- 宿主 Session JSONL 损坏、回滚、本地 Strata 默认化/共存活、长时间并发压力和恢复层不属本候选保证。显式本地路由的本轮验证是单测/回归和代码保留，没有重新跑真实本地性能。

## 5. 下一步（候选转稳定前）

1. 在备份后由用户自行选真实 desktop/profile 做安装验收；跨平台/其他 DSH 版本、共存活、真实故障注入仍待补。
2. 用更多真实编码任务比较交接卡的可接续性、遗漏率、token/耗时；当前仅一个代表样本，不作普遍质量承诺。
3. 继续观察原生云 adapter 的持久簿记事件；新增 provider 事件若会出现在摘要调用中间，应加被动事件回归，不得把它算中断；任何折叠语义变化都提升 `INSPECTOR_STATE_VERSION`。
4. 稳定版发布前按 [协作开发指南](docs/DEVELOPER_GUIDE.md) 保持全量门禁；候选标签与初始本地提交已按版本管理完成（外部交付记录有 commit/tag）。
