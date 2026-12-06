# 上游来源索引

仓库保留的九个 Howaboua 包来自
[IgorWarzocha/howaboua-pi-stuff](https://github.com/IgorWarzocha/howaboua-pi-stuff)，另有本仓维护的
`pi-ui`、`pi-session-recap` 和 `pi-schedule`。八个仍由上游维护的包固定到
`13fedde29c3e29744a4285bcdd6c6eed83d15610`，开发与集成验证使用 Pi `1.7.0`。
各包的 UPSTREAM 文档记录仍然存在的本地适配；Agent Comms 统一提供 Notes、History、共享上下文和 Board。

| 包 | 当前基线版本 | 来源与当前差异 |
| --- | --- | --- |
| pi-codex-conversion | 5.1.3 | [UPSTREAM](packages/pi-codex-conversion/UPSTREAM.md) |
| pi-ask | 0.0.23 | [UPSTREAM](packages/pi-ask/UPSTREAM.md) |
| pi-codex-imagegen | 0.0.18 | [UPSTREAM](packages/pi-codex-imagegen/UPSTREAM.md) |
| pi-agent-comms | 0.0.8 | [UPSTREAM](packages/pi-agent-comms/UPSTREAM.md) |
| pi-shepherdr | 1.0.6 | [UPSTREAM](packages/pi-shepherdr/UPSTREAM.md) |
| pi-auto-trees | 0.1.19 | [UPSTREAM](packages/pi-auto-trees/UPSTREAM.md) |
| pi-suggestions | 0.0.4 | [UPSTREAM](packages/pi-suggestions/UPSTREAM.md) |
| pi-github-watch | 0.0.10 | [UPSTREAM](packages/pi-github-watch/UPSTREAM.md) |
| pi-reactions | 0.0.3 | [UPSTREAM](packages/pi-reactions/UPSTREAM.md) |
| pi-ui | 0.3.0 | [UPSTREAM](packages/pi-ui/UPSTREAM.md) |
| pi-session-recap | 0.1.0 | [UPSTREAM](packages/pi-session-recap/UPSTREAM.md) |
| pi-schedule | 0.1.0 | [UPSTREAM](packages/pi-schedule/UPSTREAM.md) |
| pi-pstack | 0.15.50；配套技能 1.2.0 | [UPSTREAM](packages/pi-pstack/UPSTREAM.md) |

上游当前主线已移除 `pi-auto-trees`；本仓保留它作为本地独立包，未伪装成当前主线成员。Board 与 Notes 由 Agent Comms 提供，独立 Guardian 不在本仓维护。

保留各包 LICENSE、NOTICE、vendor 和嵌套来源；MIT 包许可不替代所含 Apache-2.0 等第三方条款。conversion 卡片来源与 MIT 文本在包内 CARD-LICENSE.md。根工程不将继承代码重新授权为统一自有许可。

根目录 `.oxfmtrc.json`、`.oxlintrc.json` 改编自上游同步基线，按本仓包范围调整；对应上游 MIT 原文完整保存在 [LICENSE](packages/pi-codex-conversion/LICENSE)。

独立的 [pi-ui](packages/pi-ui/UPSTREAM.md) 从本仓精简 UI 分支抽取 Thinking/Footer/活动完成提示/置顶消息的最小展示契约，并适配 pi-open-tui 的 Git Footer 段；保留相关 MIT 来源与许可，不属于上述九个上游包。

[pi-extensions](packages/pi-extensions/UPSTREAM.md) 是本仓可选整合包，包含上述十二个扩展，参照早期上游的包依赖模式，使用可独立开关的多个转发入口；成员清单和版本由本仓维护。

[pi-session-recap](packages/pi-session-recap/UPSTREAM.md) 是独立扩展，提示词与历史选择参考 OpenAI Codex 的固定提交 `69231e119bfca0b14453515e97d99688ce1c47c9`，包内保留 Apache-2.0 来源与条款；其余原创实现使用 MIT。

[pi-schedule](packages/pi-schedule/UPSTREAM.md) 独立实现，参考 Antigravity CLI `1.5.23` 的公开文档和二进制静态证据。证据与推断的边界见 [逆向记录](docs/research/antigravity-1.5.23.md)，许可边界见包内 UPSTREAM。

不保留上游个人 AGENTS/.pi 和全仓发布系统。包原始 CHANGELOG 记录上游历史，本仓当前差异由各包 UPSTREAM 持有；更新步骤见 [development](docs/development.md#手动同步上游)。
