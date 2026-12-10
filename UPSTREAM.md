# 上游来源索引

开发和集成验证使用 Pi `1.8.0`。工作区包的版本来自各包清单；只有标为「跟踪上游」的包继续按[同步流程](docs/development.md#手动同步上游)更新基线。

## 工作区包

| 包 | 版本 | 维护方式 | 来源与差异 |
| --- | --- | --- | --- |
| `@thelya/pi-codex-conversion` | 5.2.1；上游 5.2.0 | 跟踪上游 | Howaboua Agent Stuff；[本地差异](packages/pi-codex-conversion/CHANGELOG.local.md) |
| `@thelya/pi-agent-comms` | 0.0.10；上游 0.0.9 | 跟踪上游 | Howaboua Agent Stuff；[本地差异](packages/pi-agent-comms/CHANGELOG.local.md) |
| `@thelya/pi-shepherdr` | 1.0.8；上游 1.0.7 | 跟踪上游 | Howaboua Agent Stuff；[本地差异](packages/pi-shepherdr/CHANGELOG.local.md) |
| `@thelya/pi-better-skills-tool` | 0.0.18；上游 0.0.17 | 跟踪上游 | Howaboua Agent Stuff；[本地差异](packages/pi-better-skills-tool/CHANGELOG.local.md) |
| `@thelya/pi-pstack` | 0.15.52；上游 0.15.51；配套技能 1.2.0 | 跟踪上游 | Cursor Plugins；[Pi 移植差异](packages/pi-pstack/CHANGELOG.local.md) |
| `@thelya/pi-auto-trees` | 0.1.20 | 自有分叉 | Howaboua Pi Stuff；[本地差异](packages/pi-auto-trees/CHANGELOG.local.md) |
| `@thelya/pi-suggestions` | 0.0.6 | 自有分叉 | Howaboua Agent Stuff；[本地差异](packages/pi-suggestions/CHANGELOG.local.md) |
| `@thelya/pi-codex-imagegen` | 0.0.20 | 自有分叉 | Howaboua Agent Stuff；[本地差异](packages/pi-codex-imagegen/CHANGELOG.local.md) |
| `@thelya/pi-ui` | 0.3.1 | 本地原创 | 本仓 UI 抽取；[第三方归属](#第三方归属) |
| `@thelya/pi-session-recap` | 0.1.1 | 本地原创 | 独立 Pi 扩展；[Codex 参考与归属](#第三方归属) |
| `@thelya/pi-schedule` | 0.1.1 | 本地原创 | 独立 TypeScript 实现；日历解析使用 [Croner](https://github.com/Hexagon/croner) 11.0.1 (MIT)，参数校验使用 `@earendil-works/pi-schema` 1.8.0 (MIT) |
| `@thelya/pi-extensions` | 0.4.2 | 本地原创 | [整合包模式参考](#第三方归属)，成员和转发入口由本仓维护 |

### 源码基线

- **Howaboua Agent Stuff**：[IgorWarzocha/howaboua-agent-stuff @ `596ca1aa8a11252a0d8ac1025f31362e8a55757f`](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f)。根目录的 `.oxfmtrc.json` 和 `.oxlintrc.json` 也改编自该基线，MIT 许可见 [Conversion LICENSE](packages/pi-codex-conversion/LICENSE)。
- **Howaboua Pi Stuff**：[IgorWarzocha/howaboua-pi-stuff @ `4006488d10e01b7da55c3ebac5b0a7913005ba00`](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/4006488d10e01b7da55c3ebac5b0a7913005ba00/packages/pi-auto-trees)。当前 Agent Stuff 不再提供 Auto Trees，本仓保留为独立扩展。
- **Cursor Plugins**：[cursor/plugins @ `aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb`](https://github.com/cursor/plugins/tree/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb)。Lauren Tan 的 `pstack` 和 Cursor 的 `cursor-team-kit`（`control-ui`、`control-cli`、`deslop`）分别保留 [MIT](packages/pi-pstack/LICENSE) 和[配套技能 MIT](packages/pi-pstack/LICENSE.cursor-team-kit)。
- **配套依赖**：Conversion 和 Shepherdr 的共享 Codex 协议使用 `@howaboua/pi-codex-wire@0.0.1`；Agent Comms 的 Board 归档使用 `@howaboua/agent-comms-core@0.0.2`。Conversion 的 Code Mode、原生工具和 vendor 保留各自的来源记录与许可证；工具卡片归属见 [CARD-LICENSE.md](packages/pi-codex-conversion/src/tools/code-mode/CARD-LICENSE.md)。

自有分叉保留上游 MIT 归属，不再同步上游。各包保留原有许可证和第三方声明；包的 MIT 许可不替代所含 Apache-2.0 等第三方条款。

### 第三方归属

- **Imagegen**：历史 Codex 契约来自 [openai/codex @ `b545c94041017d000e2c8b2f6272705d21b85dfb`](https://github.com/openai/codex/tree/b545c94041017d000e2c8b2f6272705d21b85dfb) 的 `codex-rs/ext/image-generation/`、`codex-rs/codex-api/src/endpoint/images.rs` 和 `codex-rs/codex-api/src/images.rs`。另参考 [`40eac3ce8a`](https://github.com/openai/codex/commit/40eac3ce8a)（背景默认不透明，仅在 `transparent_background` 显式为 `true` 时透明）和 [`6ea62c4396`](https://github.com/openai/codex/commit/6ea62c4396)（每次重定向按目标重新解析代理和 `no_proxy`）。包内 `upstream/` 只保留 [REVISION](packages/pi-codex-imagegen/upstream/REVISION) 和 [LICENSE](packages/pi-codex-imagegen/upstream/LICENSE)，不包含 Rust 客户端。
- **UI 展示**：从本仓 `c3e3585232ca4b9ae709fe980d78ff345baceb0e` 的 `extensions/pi-ui` 抽取显示功能，活动完成提示另取自同一提交的 `state/activity-completion.ts`。Thinking 和 Footer 的早期归属（pi-cc-extensions、pi-compact-thinking、claude-style-tools）保留在包内 `licenses/`。Git 段改编自 [OldSuns/pi-open-tui 0.4.5 @ `d1b0cb423e71022094d9b6628583883dc4376a01`](https://github.com/OldSuns/pi-open-tui/tree/d1b0cb423e71022094d9b6628583883dc4376a01/extensions/open-tui) 的 `git.ts`、`footer.ts`、`icons.ts` 和 `utils.ts`；其 porcelain 解析参考 [pi-zentui](https://github.com/lmilojevicc/pi-zentui)。见 [MIT 归属](packages/pi-ui/licenses/pi-open-tui-LICENSE)。
- **UI 会话命名**：指令、最近消息组织和 960 字节预算改编自 [openai/codex @ `5943d7acdf01b293c950397844dd37aa70779df4`](https://github.com/openai/codex/blob/5943d7acdf01b293c950397844dd37aa70779df4/codex-rs/tui/src/app/thread_title.rs)。请求和交互使用 Pi 接口；见 [Apache-2.0](packages/pi-ui/licenses/openai-codex-LICENSE) 和 [NOTICE](packages/pi-ui/licenses/openai-codex-NOTICE)。
- **Recap**：参考 [openai/codex @ `69231e119bfca0b14453515e97d99688ce1c47c9`](https://github.com/openai/codex/tree/69231e119bfca0b14453515e97d99688ce1c47c9) 的 `codex-rs/context-fragments/src/recap_prompt.rs`（提示词和预算）、`codex-rs/tui/src/app/recap_history.rs`（历史选择）和 `codex-rs/tui/src/app/recap.rs`（空闲门槛与重试）。Pi 控制器和界面为本仓实现；见 [Apache-2.0](packages/pi-session-recap/licenses/Apache-2.0.txt) 和 [NOTICE](packages/pi-session-recap/NOTICE)。
- **整合包**：依赖声明模式参考 [IgorWarzocha/howaboua-pi-stuff @ `d67cb69b22decc4ea024236ba59dc4ddae9a2334`](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/d67cb69b22decc4ea024236ba59dc4ddae9a2334/packages/pi-extensions) 的 `@howaboua/pi-extensions@0.0.99`，未复制其实现。

## 锁定的 npm 扩展

以下包使用发布版本，不保留本地源码副本。版本由根清单、整合包清单和 Bun 锁文件固定。

| 包 | 锁定版本 | 发布来源 |
| --- | --- | --- |
| `@howaboua/pi-ask` | 0.0.24 | [npm](https://www.npmjs.com/package/@howaboua/pi-ask/v/0.0.24) |
| `@howaboua/pi-codex-provider` | 0.0.1 | [npm](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.0.1) |
| `@howaboua/pi-github-watch` | 0.0.11 | [npm](https://www.npmjs.com/package/@howaboua/pi-github-watch/v/0.0.11) |
| `@howaboua/pi-live-voice` | 0.1.1 | [npm](https://www.npmjs.com/package/@howaboua/pi-live-voice/v/0.1.1) |
| `@howaboua/pi-reactions` | 0.0.3 | [npm](https://www.npmjs.com/package/@howaboua/pi-reactions/v/0.0.3) |
