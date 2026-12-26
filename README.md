# pi-Serraly

这个工作区分别维护 Pi 终端扩展、Pi Roam 插件和 Pstack 技能。开发基线为 Pi 1.12.0、Pi Roam 1.11.0、Node ≥26.15.1、Bun 1.5.0。`@thelya/*` 由本仓维护源码并发布，包括[跟踪上游的包、自有分叉和本地原创](UPSTREAM.md#工作区包)。`@howaboua/*` 直接使用[锁定的上游 npm 版本](UPSTREAM.md#锁定的-npm-扩展)。

## Pi 终端

默认逐包安装，例如 `pi install npm:@thelya/pi-codex-conversion`。也可安装 [@thelya/pi-extensions](pi/bundles/extensions/README.md) 一次注册下表 18 个扩展，再用 `pi config` 分别启停。不要同时注册整合包和它的成员。单包安装时，先加载 `pi-ui`、Agent Comms 等在回合结束时写入记录的扩展，最后加载 Suggestions。

| 包 | 职责 |
| --- | --- |
| [@thelya/pi-codex-conversion](pi/extensions/codex-conversion/README.md) | Psychoscript Cells、PCC Notebook、工具卡片、`view_media`、`/persistent` |
| [@howaboua/pi-codex-provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.1.6) | Codex 传输、缓存、原生压缩、用量与 OpenAI 设置 |
| [@howaboua/pi-google-interactions-provider-beta](https://www.npmjs.com/package/@howaboua/pi-google-interactions-provider-beta/v/0.1.3) | Google AI Studio、Google AI Ultra、Gemini Interactions、原始媒体与 `/google-usage` |
| [@howaboua/pi-live-voice](https://www.npmjs.com/package/@howaboua/pi-live-voice/v/0.1.6) | OpenAI、Grok 和 Gemini 实时语音、听写与 LAN 遥控 |
| [@thelya/pi-better-skills-tool](pi/extensions/better-skills-tool/README.md) | 紧凑技能目录、按需读取、`$skill` 和 `/skill-mode` |
| [@thelya/pi-agent-comms](pi/extensions/agent-comms/README.md) | Notes、历史检索、上下文换窗、Board 与只读查看器 |
| [@howaboua/pi-subdir-agents](https://www.npmjs.com/package/@howaboua/pi-subdir-agents/v/0.0.13) | 发现嵌套的 `AGENTS.md`，补全未加载的上级指令 |
| [@howaboua/pi-ask](https://www.npmjs.com/package/@howaboua/pi-ask/v/0.0.27) | 交互式提问、steer、handoff 与 review |
| [@howaboua/pi-codex-imagegen](https://www.npmjs.com/package/@howaboua/pi-codex-imagegen/v/0.0.22) | 通过 Codex OAuth 或 OpenAI API 生成、编辑图片 |
| [@howaboua/pi-codex-audiogen](https://www.npmjs.com/package/@howaboua/pi-codex-audiogen/v/0.1.0) | 通过 ChatGPT Codex OAuth 生成和续写音频、试听音色 |
| [@thelya/pi-auto-trees](pi/extensions/auto-trees/README.md) | 会话 marker、prime 与 end |
| [@thelya/pi-shepherdr](pi/extensions/shepherdr/README.md) | Herdr 多代理编排、`/swarm` 面板与线程协作 |
| [@thelya/pi-github-watch](pi/extensions/github-watch/README.md) | 按需监控 GitHub Issue、PR 反馈和 Actions 运行并通知当前会话 |
| [@howaboua/pi-reactions](https://www.npmjs.com/package/@howaboua/pi-reactions/v/0.0.5) | 点选反馈；Push 和 Verify 默认可在空闲时启动回合 |
| [@thelya/pi-ui](pi/extensions/ui/README.md) | Thinking、Footer、完成计时、置顶消息和可选的自动会话命名 |
| [@thelya/pi-session-recap](pi/extensions/session-recap/README.md) | `/recap` 与默认开启的空闲回顾；临时展示，不写入模型上下文 |
| [@thelya/pi-schedule](pi/extensions/schedule/README.md) | 当前会话的计时器、cron 通知与 `/tasks` |
| [@howaboua/pi-suggestions](https://www.npmjs.com/package/@howaboua/pi-suggestions/v/0.0.7) | 空输入框的下一条消息草稿；默认开启，`/suggestions` 可关闭 |

Suggestions 生成草稿会消耗模型额度；Codex Provider 默认在 Pi 运行期间兑换即将到期的 Reset Credits。详见[扩展设置与用量](docs/development.md#扩展设置与用量)。

### 可选扩展

- `pi install npm:@howaboua/pi-mcp@0.1.0` 接管内置 MCP 连接，继续使用 `mcp.json`、`/mcp` 和原登录机制，支持 Tasks、Events、Skills、Apps、交互确认和服务器提示词命令。
- `pi install npm:@howaboua/pi-codex-web-run@0.0.16` 提供 `web_run` 和 PCC 的 `tools.web__run()`，可搜索网页与图片、打开页面、跟随链接及页内查找。默认使用 Codex 身份；兼容端点须提供 `/alpha/search` 和所需认证，普通 OpenAI API Key 不等于搜索权限。

Codex Provider 和 Live Voice 可独立于 PCC 使用。Shepherdr 可选接入 Agent Comms。`@howaboua/pi-codex-wire` 与 `@howaboua/agent-comms-core` 是配套库，不登记为扩展。

## Pi Roam

[19 个独立插件](roam/README.md)中，Codex Conversion、Agent Comms、Better Skills、GitHub Watch 在本仓维护源码，另外 15 个锁定上游 npm 版本。使用 `pi-roam plugin install` 分别安装；终端整合包不加载它们。两端共享实现，不同步登录、设置和会话数据。

## 原生技能

[@thelya/pi-pstack](skills/pstack/README.md) 提供 61 项技能与 22 个工程 playbook。用 `pi install npm:@thelya/pi-pstack` 单独登记。搭配 [Better Skills](pi/extensions/better-skills-tool/README.md) 时，用 `$poteto-mode <任务>` 调用，用 `/skill-mode` 按会话分支固定技能。

## 开发与交付

[构建、隔离验证与上游同步](docs/development.md) · [npm 发布](docs/development.md#npm-发布) · [包版本、源码基线与第三方归属](UPSTREAM.md)
