# pi-Serraly

Pi 扩展与技能工作区。工作区包使用 `@thelya/*` 作用域发布到公共 npm。开发环境使用 Pi 1.11.0、Node ≥24.0 和 Bun 1.4.2。

## 扩展

| 包 | 职责 |
| --- | --- |
| [@thelya/pi-codex-conversion](packages/pi-codex-conversion/README.md) | Codex 工具执行、Code Mode、Psychoscript、TS Notebook 与默认工具卡 |
| [@howaboua/pi-codex-provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.1.4) | Codex 传输、缓存、原生压缩、用量与 OpenAI 设置 |
| [@howaboua/pi-live-voice](https://www.npmjs.com/package/@howaboua/pi-live-voice/v/0.1.4) | OpenAI、Grok 和 Gemini 实时语音、听写与 LAN 遥控 |
| [@howaboua/pi-ask](https://www.npmjs.com/package/@howaboua/pi-ask/v/0.0.26) | 交互式提问、steer/handoff/review |
| [@thelya/pi-codex-imagegen](packages/pi-codex-imagegen/README.md) | 图像生成与编辑 |
| [@thelya/pi-agent-comms](packages/pi-agent-comms/README.md) | Notes、历史检索、上下文窗口、共享任务板与只读查看器 |
| [@thelya/pi-better-skills-tool](packages/pi-better-skills-tool/README.md) | 在系统提示中列出技能，按需读取，支持 `$skill` 和 `/skill-mode` |
| [@thelya/pi-shepherdr](packages/pi-shepherdr/README.md) | Herdr 多代理编排 |
| [@thelya/pi-auto-trees](packages/pi-auto-trees/README.md) | 会话 marker、prime 与 end |
| [@thelya/pi-suggestions](packages/pi-suggestions/README.md) | 空输入框中的下一步请求草稿；独立模型，默认关闭 |
| [@thelya/pi-github-watch](packages/pi-github-watch/README.md) | 按需监控 GitHub Issue、PR 反馈和 Actions 运行，通知当前会话 |
| [@howaboua/pi-reactions](https://www.npmjs.com/package/@howaboua/pi-reactions/v/0.0.4) | 给已完成的回复点选反馈，默认随下一条普通输入交给代理 |
| [@thelya/pi-ui](packages/pi-ui/README.md) | Thinking、Footer、活动完成提示、置顶用户消息和可配置模型的自动会话命名 |
| [@thelya/pi-session-recap](packages/pi-session-recap/README.md) | TUI 的 `/recap` 与默认开启的空闲任务摘要；临时展示，不写入模型上下文 |
| [@thelya/pi-schedule](packages/pi-schedule/README.md) | 当前会话的计时器、cron 通知与 `/tasks` 管理 |

默认逐包登记，例如 `pi install npm:@thelya/pi-codex-conversion`。可选的 [@thelya/pi-extensions](packages/pi-extensions/README.md) 集中提供表中的十一个工作区扩展和四个锁定的 npm 扩展；用 `pi install npm:@thelya/pi-extensions` 登记后可分别启停，不要与成员重复登记。

各扩展均可独立启用，跨包协作仅通过公开导出与可选协议衔接。Codex Provider 和 Live Voice 不依赖 Conversion，Codex Provider 可直接与 Agent Comms 协调压缩和开发者消息，Shepherdr 可选接入 Agent Comms。共享运行库 `@howaboua/pi-codex-wire` 和 `@howaboua/agent-comms-core` 不作为独立入口登记。

## 原生技能

[@thelya/pi-pstack](packages/pi-pstack/README.md) 提供 61 项技能与 22 个工程 playbook。这个包不包含在整合包中，用 `pi install npm:@thelya/pi-pstack` 单独登记。搭配 [Better Skills](packages/pi-better-skills-tool/README.md) 时，用 `$poteto-mode <任务>` 调用，用 `/skill-mode` 按会话分支固定技能。

## 开发与部署

开发命令见[工具链与命令](docs/development.md#工具链与命令)，发包流程见 [npm 发布](docs/development.md#npm-发布)。也可在独立的[本地安装工作区](docs/development.md#本地安装工作区)登记并更新扩展。

## 维护导航

- [开发、隔离验收与上游同步](docs/development.md)
- [包版本、源码基线与第三方归属](UPSTREAM.md)
