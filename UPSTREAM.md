# 上游来源索引

保留的 Howaboua 源码包以
[IgorWarzocha/howaboua-agent-stuff](https://github.com/IgorWarzocha/howaboua-agent-stuff) 的提交
[`596ca1aa8a11252a0d8ac1025f31362e8a55757f`](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f) 为同步基线。
开发与集成验证使用 Pi `1.8.0`。11 个 workspace 包包括九个独立扩展、一个原生技能包和一个可选整合包；各包的 UPSTREAM 文档记录自己的来源和本地适配。另有五个独立扩展以锁定的 npm 版本安装。

## 工作区包

| 包 | 当前基线版本 | 来源与当前差异 |
| --- | --- | --- |
| pi-codex-conversion | 5.2.0 | [UPSTREAM](packages/pi-codex-conversion/UPSTREAM.md) |
| pi-codex-imagegen | 0.0.19 | [UPSTREAM](packages/pi-codex-imagegen/UPSTREAM.md) |
| pi-agent-comms | 0.0.9 | [UPSTREAM](packages/pi-agent-comms/UPSTREAM.md) |
| pi-shepherdr | 1.0.7 | [UPSTREAM](packages/pi-shepherdr/UPSTREAM.md) |
| pi-auto-trees | 0.1.19 | [UPSTREAM](packages/pi-auto-trees/UPSTREAM.md) |
| pi-suggestions | 0.0.5 | [UPSTREAM](packages/pi-suggestions/UPSTREAM.md) |
| pi-ui | 0.3.0 | [UPSTREAM](packages/pi-ui/UPSTREAM.md) |
| pi-session-recap | 0.1.0 | [UPSTREAM](packages/pi-session-recap/UPSTREAM.md) |
| pi-schedule | 0.1.0 | [UPSTREAM](packages/pi-schedule/UPSTREAM.md) |
| pi-pstack | 0.15.50；配套技能 1.2.0 | [UPSTREAM](packages/pi-pstack/UPSTREAM.md) |
| pi-extensions | 0.4.0（十四个转发入口） | [UPSTREAM](packages/pi-extensions/UPSTREAM.md) |

上游当前主线已移除 `pi-auto-trees`；本仓保留它作为本地独立包，未伪装成当前主线成员。Board 与 Notes 由 Agent Comms 提供，独立 Guardian 不在本仓维护。

保留各包 LICENSE、NOTICE、vendor 和嵌套来源；MIT 包许可不替代所含 Apache-2.0 等第三方条款。conversion 卡片来源与 MIT 文本在包内 CARD-LICENSE.md。根工程不将继承代码重新授权为统一自有许可。

根目录 `.oxfmtrc.json`、`.oxlintrc.json` 改编自上游同步基线，按本仓包范围调整；对应上游 MIT 原文完整保存在 [LICENSE](packages/pi-codex-conversion/LICENSE)。

独立的 [pi-ui](packages/pi-ui/UPSTREAM.md) 从本仓精简 UI 分支抽取 Thinking/Footer/活动完成提示/置顶消息的最小展示契约，并适配 pi-open-tui 的 Git Footer 段；保留相关 MIT 来源与许可。

[pi-extensions](packages/pi-extensions/UPSTREAM.md) 是本仓可选整合包，参照早期上游的包依赖模式；成员清单和版本由本仓维护，转发九个 workspace 扩展和五个 npm 扩展，不包含技能包。

[pi-session-recap](packages/pi-session-recap/UPSTREAM.md) 是独立扩展，提示词与历史选择参考 OpenAI Codex 的固定提交 `69231e119bfca0b14453515e97d99688ce1c47c9`，包内保留 Apache-2.0 来源与条款；其余原创实现使用 MIT。

[pi-schedule](packages/pi-schedule/UPSTREAM.md) 独立实现，参考 Antigravity CLI `1.5.23` 的公开文档和二进制静态证据。证据与推断的边界见 [逆向记录](docs/research/antigravity-1.5.23.md)，许可边界见包内 UPSTREAM。

不保留上游个人 AGENTS/.pi 和全仓发布系统。包原始 CHANGELOG 记录上游历史，本仓当前差异由各包 UPSTREAM 持有；更新步骤见 [development](docs/development.md#手动同步上游)。

## 锁定的 npm 扩展

以下包使用发布版本，不保留本地源码副本。版本由根清单、整合包清单和 Bun 锁文件固定。

| 包 | 锁定版本 | 发布来源 |
| --- | --- | --- |
| `@howaboua/pi-ask` | 0.0.24 | [npm](https://www.npmjs.com/package/@howaboua/pi-ask/v/0.0.24) |
| `@howaboua/pi-codex-provider` | 0.0.1 | [npm](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.0.1) |
| `@howaboua/pi-github-watch` | 0.0.11 | [npm](https://www.npmjs.com/package/@howaboua/pi-github-watch/v/0.0.11) |
| `@howaboua/pi-live-voice` | 0.1.1 | [npm](https://www.npmjs.com/package/@howaboua/pi-live-voice/v/0.1.1) |
| `@howaboua/pi-reactions` | 0.0.3 | [npm](https://www.npmjs.com/package/@howaboua/pi-reactions/v/0.0.3) |
