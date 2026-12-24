# Pi Roam 插件

使用 Pi Roam 1.11.0，Node.js ≥26.15.1。插件独立安装；Pi 终端的 `pi install`、整合包和配置不控制 Roam。两个宿主共享部分代码，但不复制设置、会话、Notes、Board 和登录信息。

在运行中的 Pi 上用 `pi-roam plugin install npm:<包名>@<版本>`，或在 Plugins 页添加相同的 `npm:` 来源。例如：

```sh
pi-roam plugin install npm:@howaboua/pi-roam-ask@0.1.0
pi-roam plugin list
```

版本与 npm 链接见[来源索引](../UPSTREAM.md#锁定的-npm-扩展)。本仓源码包发布后可用同一命令按 `@thelya` 包名安装。npm 包名不是运行时标识；替换已安装的同名插件时，先核对来源和设置，避免同时加载两份。

## 本仓维护

| 包 | 行为 |
| --- | --- |
| [@thelya/pi-roam-codex-conversion](plugins/codex-conversion/README.md) | Cells、项目 Notebook、`view_media` 和补丁；按 Roam 权限运行，使用原生 Steps |
| [@thelya/pi-roam-agent-comms](plugins/agent-comms/README.md) | Notes、History、Board 与 Swarm；使用 Roam 自己的存储、面板和换窗权限 |
| [@thelya/pi-roam-better-skills-tool](plugins/better-skills-tool/README.md) | 使用原生技能来源和动态发现，替换为紧凑目录；`$` 补全与 `@` 点名共存 |
| [@thelya/pi-roam-github-watch](plugins/github-watch/README.md) | 按工作机、账号和会话监听；与 Pi 共用通知、暂停与重试规则 |

## 上游发布包

下面的短名都加 `@howaboua/pi-roam-` 前缀。按需安装，不会自动启用全套插件。

| 短名 | 用途与前提 |
| --- | --- |
| `codex-provider`、`google-interactions-provider-beta`、`grok-tools` | Codex、Gemini Interactions 或 Grok 能力；使用各自的账号与模型设置 |
| `browser`、`chatgpt-sites` | Chromium 操作面板、ChatGPT Sites 项目管理 |
| `codex-web-run` | 需要有效的 Codex OAuth，并为会话开启搜索；消耗对应的订阅额度 |
| `codex-imagegen` | 选择 Codex OAuth 或 OpenAI API，计费路线独立，不自动互相回退。聊天模型能经网关运行并不表示图像请求也走同一路线 |
| `live-voice`、`disca` | 实时语音、Discord 会话 |
| `ask`、`reactions`、`suggestions` | 问答交接、反馈和草稿。未设置且无继承值时默认生成建议，另计模型用量，可在设置中关闭 |
| `subdir-agents`、`guardian` | 嵌套目录指令、工具审批与约束 |
| `mcp` | 替代内置 MCP；使用前运行 `pi-roam plugin off pi.mcp`，避免重复连接和两组工具。如需换回，先停用上游插件，再启用 `pi.mcp` |

**Suggestions 的草稿按对话共享**。上游 0.1.0 在有人订阅时预测，同一对话的多个查看者共用一次请求。Notes 完成任务后换窗不会取消该次预测，草稿可能仍来自换窗前的上下文。关闭设置可阻止后续预测，但不保证清空已显示的草稿或取消在途请求。可按 Esc 忽略草稿；接受只填入输入框，不会自动发送。

## 开发与验证

从仓库根目录安装开发依赖并运行 `bun run build`。用 `bun run check -- --package pi-roam-agent-comms` 检查单包，或 `npm run verify` 检查整个工作区。`pi-roam plugin check` 不启动服务；它不能替代离线测试宿主或真实会话验收。

插件发布源码和契约，宿主提供 SDK。先修改 `shared/` 下的原始实现，再运行 `bun run sync:shared` 生成各包内副本。目录安装需自行准备依赖，不能把开发工作树直接注册到真实设置；特别是 PCC 的 `psychoscript` 及其传递依赖必须能在插件内解析，不能是指向外部缓存的软链接。详见[安装工作区](../docs/development.md#本地安装工作区)与[官方参考](../AGENTS.md#pi-roam-references)。
