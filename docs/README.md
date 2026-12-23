# 文档导航

[后续开发规划](ROADMAP.md) · [宣传视频制作提示词](VIDEO_PROMPT.md)

历史评测设计与发布门槛见 [rc.6 开发计划](RC6_PLAN.md)。

本仓库按读者分入口，避免先读数百 KB 历史日志。

| 读者 | 先读 | 需要时再读 |
| --- | --- | --- |
| 普通用户（在网页 DSH 里用插件） | 根目录 [README.md](../README.md) 的“两步上手” → [USER_GUIDE.md](USER_GUIDE.md) | [CHANGELOG.md](../CHANGELOG.md)、[HANDOFF.md](../HANDOFF.md) 的限制 |
| 协作开发者（改代码/文档/测试） | [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md) → [DESIGN.md](../DESIGN.md) | [HANDOFF.md](../HANDOFF.md)、[AGENTS.md](../AGENTS.md) |
| AI 助手（新会话接手） | [AGENTS.md](../AGENTS.md) | 按任务读 `DEVELOPER_GUIDE.md`、`DESIGN.md` 与当前 `HANDOFF.md` |
| 发布/验收人员 | [HANDOFF.md](../HANDOFF.md) | `.preview/` 中的隔离验收报告与交付 JSON |

## 当前文档

- [README.md](../README.md)：项目是什么、最短安装/使用、默认设置和文档地图。
- [docs/USER_GUIDE.md](USER_GUIDE.md)：面向普通用户的完整交互、隐私、费用和常见问题。
- [docs/DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md)：命令、源码地图、修改套路、测试和发布门禁。
- [AGENTS.md](../AGENTS.md)：给 AI/新会话的操作许可、硬规则与最短验证路径。
- [DESIGN.md](../DESIGN.md)：当前架构、检查点契约、路由策略、事务与安全边界。
- [HANDOFF.md](../HANDOFF.md)：当前版本状态、已做改动、验证证据、剩余风险和下一步。
- [CHANGELOG.md](../CHANGELOG.md)：按版本记录用户可见变化与不变量。

## 历史资料

`docs/archive/` 保存文档重构前的原文，只用于追溯。历史文章的版本判断、路径、“还不是 v1”和下一步均是当时快照；新工作不要以其旧待办覆盖当前 `HANDOFF.md`。

- [README-through-0.15.0.md](archive/README-through-0.15.0.md)
- [DESIGN-through-0.15.0.md](archive/DESIGN-through-0.15.0.md)
- [HANDOFF-through-0.15.0.md](archive/HANDOFF-through-0.15.0.md)
- [HANDOFF-1.0.0-rc.1.md](archive/HANDOFF-1.0.0-rc.1.md)

## 维护规则

1. 用户可见说明只放 `README.md` 与 `docs/USER_GUIDE.md`，不要混入验证流水。
2. 架构不变量更新到 `DESIGN.md`；改代码的步骤和门禁更新到 `docs/DEVELOPER_GUIDE.md`；当前状态更新到 `HANDOFF.md`。
3. 新增长篇实验记录时按版本放 `docs/archive/`，根文档只保留结论和链接。
4. 文档链接用相对路径；命令中的版本号仅当前发布文件适用。
