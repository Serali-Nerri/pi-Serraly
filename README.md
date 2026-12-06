# pi-Serraly

自用的 Pi 扩展与技能源码工作区：Bun workspaces，**Pi 1.8.0 / Node ≥22.19 / Bun 1.4.2**，不发布 npm。

11 个 workspace 包包括九个独立扩展、原生技能包和可选整合包；另有五个扩展以锁定的 npm 版本安装。版本与来源见 [UPSTREAM.md](UPSTREAM.md)。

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
| [pi-github-watch](https://www.npmjs.com/package/@howaboua/pi-github-watch/v/0.0.11) | 按需监控 GitHub Issue、PR 反馈 和 Actions 运行，通知当前会话 |
| [pi-reactions](https://www.npmjs.com/package/@howaboua/pi-reactions/v/0.0.3) | 给已完成的回复点选反馈，默认随下一条普通输入交给代理 |
| [pi-ui](packages/pi-ui/README.md) | Thinking、Footer、活动完成提示、置顶用户消息和可配置模型的自动会话命名 |
| [pi-session-recap](packages/pi-session-recap/README.md) | TUI 的 `/recap` 与默认开启的空闲任务摘要；临时展示，不写入模型上下文 |
| [pi-schedule](packages/pi-schedule/README.md) | 当前会话的计时器、cron 通知与 `/tasks` 管理 |

默认逐包注册，只启用需要的包。可选的 [pi-extensions](packages/pi-extensions/README.md) 0.4.0 一次登记上述十四个扩展的独立入口，可在 `pi config` 中分别开关；不要与其中成员重复登记。context-view 从其独立上游安装。

Codex Conversion、Codex Provider 与 Live Voice 可以独立启用。旧合并版的设置迁移见 [development](docs/development.md#本地安装工作区)。

Schedule 参照 Antigravity CLI 的行为独立实现。静态证据和未确认项见 [Antigravity 1.5.23 逆向记录](docs/research/antigravity-1.5.23.md)。

Notes/History 由 Agent Comms 提供，不内置于 conversion。需要时单独登记 Agent Comms，或启用整合包中的 Agent Comms 入口；旧 Notes 与 Board 设置会按迁移规则保留，详见 [Agent Comms README](packages/pi-agent-comms/README.md)。

Shepherdr 需要 Herdr Core ≥0.1.21，不再支持旧 Herdr TUI 后端；Agent Comms 的 Notes 与 Board 都是可选集成。本仓不再保留独立的 Board、Notes 或 Guardian 包。详见 [Shepherdr README](packages/pi-shepherdr/README.md)。

## 原生技能

[pi-pstack](packages/pi-pstack/README.md) 提供 60 项技能与 22 个工程 playbook。单独登记后，用 `/skill:poteto-mode <任务>` 调用；不启动持久模式，也不包含在整合包中。

## 开发与部署

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build -- --package pi-codex-conversion
bun run check -- --package pi-codex-conversion
bun run test -- --package pi-codex-conversion
```

开发仓库与安装工作区分开。安装工作区保留完整仓库文件但不含 `.git`，默认放在 `~/.pi/pi-Serraly`：用 Bun 准备依赖和产物，再用原生 Pi 命令逐包登记，例如 `pi install ~/.pi/pi-Serraly/packages/pi-codex-conversion`，或统一登记 `pi-extensions`。所有扩展共用这一工作区，不另复制仓库。本地路径原地加载；Pi 不复制、不构建、不安装其依赖。根目录不注册扩展，安装全部依赖也不会自动启用所有包。

安装工作区整体更新，不在安装目录执行 Git 操作；历史保留在开发仓库。已登记的包在下一次完整启动时加载更新。依赖准备、设置变更、更新及回滚步骤见 [development](docs/development.md#本地安装工作区)。

跨包或构建、安装、release 工具修改使用 `npm run verify`。`bun run release -- --output /absolute/path/to/new-release` 保留为可选的离线整仓快照，不是日常安装的前置步骤。

自动验证在隔离环境中离线运行。真实登录、模型及外部服务验收须另行授权，见 [测试与隔离](docs/development.md#测试与隔离)。

## 维护导航

- [架构与依赖](docs/architecture.md)
- [命令、隔离、发布与手动更新](docs/development.md)
- [Howaboua 上游固定提交与包版本](UPSTREAM.md)，以及各包 UPSTREAM、README、LICENSE

旧扩展、共享库与旧构建发布框架不参与当前运行或维护；历史保留在 Git 中。
