# pi-Serraly

自用的 Pi 扩展与技能工作区。开发环境使用 Pi 1.8.0、Node ≥22.19 和 Bun 1.4.2，不发布 npm。

## 扩展

| 包 | 职责 |
| --- | --- |
| [pi-codex-conversion](packages/pi-codex-conversion/README.md) | Codex 工具执行、Code Mode、TS Notebook 与默认工具卡 |
| [pi-codex-provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.0.1) | Codex 传输、缓存、原生压缩、用量与 OpenAI 设置 |
| [pi-live-voice](https://www.npmjs.com/package/@howaboua/pi-live-voice/v/0.1.1) | OpenAI、Grok 和 Gemini 实时语音、听写与 LAN 遥控 |
| [pi-ask](https://www.npmjs.com/package/@howaboua/pi-ask/v/0.0.24) | 交互式提问、steer/handoff/review |
| [pi-codex-imagegen](packages/pi-codex-imagegen/README.md) | 图像生成与编辑 |
| [pi-agent-comms](packages/pi-agent-comms/README.md) | Notes、历史检索、上下文窗口、共享任务板与只读查看器 |
| [pi-shepherdr](packages/pi-shepherdr/README.md) | Herdr 多代理编排 |
| [pi-auto-trees](packages/pi-auto-trees/README.md) | 会话 marker、prime 与 end |
| [pi-suggestions](packages/pi-suggestions/README.md) | 空输入框中的下一步请求草稿；独立模型，默认关闭 |
| [pi-github-watch](https://www.npmjs.com/package/@howaboua/pi-github-watch/v/0.0.11) | 按需监控 GitHub Issue、PR 反馈和 Actions 运行，通知当前会话 |
| [pi-reactions](https://www.npmjs.com/package/@howaboua/pi-reactions/v/0.0.3) | 给已完成的回复点选反馈，默认随下一条普通输入交给代理 |
| [pi-ui](packages/pi-ui/README.md) | Thinking、Footer、活动完成提示、置顶用户消息和可配置模型的自动会话命名 |
| [pi-session-recap](packages/pi-session-recap/README.md) | TUI 的 `/recap` 与默认开启的空闲任务摘要；临时展示，不写入模型上下文 |
| [pi-schedule](packages/pi-schedule/README.md) | 当前会话的计时器、cron 通知与 `/tasks` 管理 |

默认逐包登记。可选的 [pi-extensions](packages/pi-extensions/README.md) 集中提供表中十四个扩展，可分别启停；不要与成员重复登记。

## 原生技能

[pi-pstack](packages/pi-pstack/README.md) 提供 60 项技能与 22 个工程 playbook。单独登记后，用 `/skill:poteto-mode <任务>` 调用；不启动持久模式，也不包含在整合包中。

## 开发与部署

开发命令见[工具链与命令](docs/development.md#工具链与命令)。在独立的[本地安装工作区](docs/development.md#本地安装工作区)登记并更新扩展；需要离线快照时使用[可选整仓 Release](docs/development.md#可选整仓-release)。

## 维护导航

- [架构与依赖](docs/architecture.md)
- [开发、隔离验收与上游同步](docs/development.md)
- [包版本、源码基线与第三方归属](UPSTREAM.md)
