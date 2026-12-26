# 上游来源索引

开发和集成验证使用 Pi `1.12.0` 与 Pi Roam `1.11.0`。工作区包的版本来自各包清单；只有标为「跟踪上游」的包继续按[同步流程](docs/development.md#手动同步上游)更新基线。

## 工作区包

| 包 | 版本 | 维护方式 | 来源与差异 |
| --- | --- | --- | --- |
| `@thelya/pi-codex-conversion` | 6.1.0 | 跟踪上游 | Howaboua Agent Stuff（Pi）；[本地差异](pi/extensions/codex-conversion/CHANGELOG.local.md) |
| `@thelya/pi-agent-comms` | 0.3.0 | 跟踪上游 | Howaboua Agent Stuff（Pi）；[本地差异](pi/extensions/agent-comms/CHANGELOG.local.md) |
| `@thelya/pi-shepherdr` | 1.2.0 | 跟踪上游 | Howaboua Agent Stuff（Pi）；[本地差异](pi/extensions/shepherdr/CHANGELOG.local.md) |
| `@thelya/pi-better-skills-tool` | 0.0.23；上游 0.0.20 | 跟踪上游 | Howaboua Agent Stuff（Pi）；[本地差异](pi/extensions/better-skills-tool/CHANGELOG.local.md) |
| `@thelya/pi-pstack` | 0.15.53；上游 0.15.51；配套技能 1.2.0 | 跟踪上游 | Cursor Plugins；[Pi 移植差异](skills/pstack/CHANGELOG.local.md) |
| `@thelya/pi-auto-trees` | 0.1.23 | 自有分叉 | Howaboua Pi Stuff；[本地差异](pi/extensions/auto-trees/CHANGELOG.local.md) |
| `@thelya/pi-github-watch` | 0.0.16 | 自有分叉 | Howaboua Agent Stuff（Pi）；[本地差异](pi/extensions/github-watch/CHANGELOG.local.md) |
| `@thelya/pi-ui` | 0.3.5 | 本地原创 | 本仓 UI 抽取；[第三方归属](#第三方归属) |
| `@thelya/pi-session-recap` | 0.1.4 | 本地原创 | 独立 Pi 扩展；[Codex 参考与归属](#第三方归属) |
| `@thelya/pi-schedule` | 0.1.5 | 本地原创 | 独立 TypeScript 实现；日历解析使用 [Croner](https://github.com/Hexagon/croner) 11.0.1 (MIT)，参数校验使用 `@earendil-works/pi-schema` 1.12.0 (MIT) |
| `@thelya/pi-extensions` | 0.4.11 | 本地原创 | [整合包模式参考](#第三方归属)，成员和转发入口由本仓维护 |
| `@thelya/pi-roam-codex-conversion` | 0.1.1 | 跟踪上游 | Howaboua Agent Stuff（Roam）；[本地差异](roam/plugins/codex-conversion/CHANGELOG.local.md) |
| `@thelya/pi-roam-agent-comms` | 0.1.0 | 跟踪上游 | Howaboua Agent Stuff（Roam）；[本地差异](roam/plugins/agent-comms/CHANGELOG.local.md) |
| `@thelya/pi-roam-better-skills-tool` | 0.1.0 | 跟踪上游 | Howaboua Agent Stuff（Roam）；[本地差异](roam/plugins/better-skills-tool/CHANGELOG.local.md) |
| `@thelya/pi-roam-github-watch` | 0.1.0 | 自有分叉 | Howaboua Agent Stuff（Roam）；[本地差异](roam/plugins/github-watch/CHANGELOG.local.md) |

### 源码基线

- **Howaboua Agent Stuff（Pi）**：[IgorWarzocha/howaboua-agent-stuff @ `a18740ff1e294a6e37dbd68de4806721dfc97387`](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/a18740ff1e294a6e37dbd68de4806721dfc97387)。根目录的 `.oxfmtrc.json` 和 `.oxlintrc.json` 也改编自该基线，MIT 许可见 [Conversion LICENSE](pi/extensions/codex-conversion/LICENSE)。
- **Howaboua Agent Stuff（Roam）**：[IgorWarzocha/howaboua-agent-stuff @ `c009c7f67e74826e93174c656ff625664693cdf7`](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/c009c7f67e74826e93174c656ff625664693cdf7)。
- **Howaboua Pi Stuff**：[IgorWarzocha/howaboua-pi-stuff @ `4006488d10e01b7da55c3ebac5b0a7913005ba00`](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/4006488d10e01b7da55c3ebac5b0a7913005ba00/pi/extensions/auto-trees)。当前 Agent Stuff 不再提供 Auto Trees，本仓保留为独立扩展。
- **Cursor Plugins**：[cursor/plugins @ `aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb`](https://github.com/cursor/plugins/tree/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb)。Lauren Tan 的 `pstack` 和 Cursor 的 `cursor-team-kit`（`control-ui`、`control-cli`、`deslop`）分别保留 [MIT](skills/pstack/LICENSE) 和[配套技能 MIT](skills/pstack/LICENSE.cursor-team-kit)。
- **配套依赖**：Conversion 和 Shepherdr 使用 `@howaboua/pi-codex-wire@0.2.1`；Agent Comms 的 Board 归档使用 `@howaboua/agent-comms-core@0.0.5`。共享的 [TypeScript 补丁解析](shared/codex-conversion/patch/LICENSE.md)、[原生执行桥](pi/extensions/codex-conversion/src/tools/exec/rust/UPSTREAM)、[PTY](pi/extensions/codex-conversion/src/tools/rust/crates/codex-utils-pty/UPSTREAM) 和 [Bash 语法 WASM](pi/extensions/codex-conversion/vendor/tree-sitter-bash/UPSTREAM) 保留各自的来源记录；工具卡片归属见 [CARD-LICENSE.md](pi/extensions/codex-conversion/src/tools/code-mode/CARD-LICENSE.md)。

自有分叉保留上游 MIT 归属，独立演进。GitHub Watch 两端均以[本地重构](https://github.com/Serali-Nerri/pi-Serraly/commit/cb9bb4eead92dc21a6c8986697efee94f9d01ad4)为准，选择性吸收上游增强。各包保留原有许可证和第三方声明；包的 MIT 许可不替代所含 Apache-2.0 等第三方条款。

### 第三方归属

- **UI 展示**：从本仓 `c3e3585232ca4b9ae709fe980d78ff345baceb0e` 的 `extensions/pi-ui` 抽取显示功能，活动完成提示另取自同一提交的 `state/activity-completion.ts`。Thinking 和 Footer 的早期归属（pi-cc-extensions、pi-compact-thinking、claude-style-tools）保留在包内 `licenses/`。Git 段改编自 [OldSuns/pi-open-tui 0.4.5 @ `d1b0cb423e71022094d9b6628583883dc4376a01`](https://github.com/OldSuns/pi-open-tui/tree/d1b0cb423e71022094d9b6628583883dc4376a01/extensions/open-tui) 的 `git.ts`、`footer.ts`、`icons.ts` 和 `utils.ts`；其 porcelain 解析参考 [pi-zentui](https://github.com/lmilojevicc/pi-zentui)。见 [MIT 归属](pi/extensions/ui/licenses/pi-open-tui-LICENSE)。
- **UI 会话命名**：指令、最近消息组织和 960 字节预算改编自 [openai/codex @ `5943d7acdf01b293c950397844dd37aa70779df4`](https://github.com/openai/codex/blob/5943d7acdf01b293c950397844dd37aa70779df4/codex-rs/tui/src/app/thread_title.rs)。请求和交互使用 Pi 接口；见 [Apache-2.0](pi/extensions/ui/licenses/openai-codex-LICENSE) 和 [NOTICE](pi/extensions/ui/licenses/openai-codex-NOTICE)。
- **Recap**：参考 [openai/codex @ `69231e119bfca0b14453515e97d99688ce1c47c9`](https://github.com/openai/codex/tree/69231e119bfca0b14453515e97d99688ce1c47c9) 的 `codex-rs/context-fragments/src/recap_prompt.rs`（提示词和预算）、`codex-rs/tui/src/app/recap_history.rs`（历史选择）和 `codex-rs/tui/src/app/recap.rs`（空闲门槛与重试）。Pi 控制器和界面为本仓实现；见 [Apache-2.0](pi/extensions/session-recap/licenses/Apache-2.0.txt) 和 [NOTICE](pi/extensions/session-recap/NOTICE)。
- **整合包**：依赖声明模式参考 [IgorWarzocha/howaboua-pi-stuff @ `d67cb69b22decc4ea024236ba59dc4ddae9a2334`](https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/d67cb69b22decc4ea024236ba59dc4ddae9a2334/pi/bundles/extensions) 的 `@howaboua/pi-extensions@0.0.99`，未复制其实现。

## 锁定的 npm 扩展

以下发布包的精确版本由根清单与 Bun 锁文件固定。只有标记为「Pi 整合包」的依赖同时出现在整合包中。插件按原作用域安装，不复制源码、改名发布或随另一个宿主加载。两个配套运行库见[源码基线](#源码基线)。

| 包 | 锁定版本 | 集成方式 | 发布来源 |
| --- | --- | --- | --- |
| `@howaboua/pi-ask` | 0.0.27 | Pi 整合包 | [npm](https://www.npmjs.com/package/@howaboua/pi-ask/v/0.0.27) |
| `@howaboua/pi-codex-audiogen` | 0.1.0 | Pi 整合包 | [npm](https://www.npmjs.com/package/@howaboua/pi-codex-audiogen/v/0.1.0) |
| `@howaboua/pi-codex-imagegen` | 0.0.22 | Pi 整合包 | [npm](https://www.npmjs.com/package/@howaboua/pi-codex-imagegen/v/0.0.22) |
| `@howaboua/pi-codex-provider` | 0.1.6 | Pi 整合包 | [npm](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.1.6) |
| `@howaboua/pi-google-interactions-provider-beta` | 0.1.3 | Pi 整合包 | [npm](https://www.npmjs.com/package/@howaboua/pi-google-interactions-provider-beta/v/0.1.3) |
| `@howaboua/pi-live-voice` | 0.1.6 | Pi 整合包 | [npm](https://www.npmjs.com/package/@howaboua/pi-live-voice/v/0.1.6) |
| `@howaboua/pi-reactions` | 0.0.5 | Pi 整合包 | [npm](https://www.npmjs.com/package/@howaboua/pi-reactions/v/0.0.5) |
| `@howaboua/pi-subdir-agents` | 0.0.13 | Pi 整合包 | [npm](https://www.npmjs.com/package/@howaboua/pi-subdir-agents/v/0.0.13) |
| `@howaboua/pi-suggestions` | 0.0.7 | Pi 整合包 | [npm](https://www.npmjs.com/package/@howaboua/pi-suggestions/v/0.0.7) |
| `@howaboua/pi-codex-web-run` | 0.0.16 | Pi 独立可选 | [npm](https://www.npmjs.com/package/@howaboua/pi-codex-web-run/v/0.0.16) |
| `@howaboua/pi-mcp` | 0.1.0 | Pi 独立可选 | [npm](https://www.npmjs.com/package/@howaboua/pi-mcp/v/0.1.0) |
| `@howaboua/pi-roam-ask` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-ask/v/0.1.0) |
| `@howaboua/pi-roam-browser` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-browser/v/0.1.0) |
| `@howaboua/pi-roam-chatgpt-sites` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-chatgpt-sites/v/0.1.0) |
| `@howaboua/pi-roam-codex-imagegen` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-codex-imagegen/v/0.1.0) |
| `@howaboua/pi-roam-codex-provider` | 0.1.1 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-codex-provider/v/0.1.1) |
| `@howaboua/pi-roam-codex-web-run` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-codex-web-run/v/0.1.0) |
| `@howaboua/pi-roam-disca` | 0.1.1 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-disca/v/0.1.1) |
| `@howaboua/pi-roam-google-interactions-provider-beta` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-google-interactions-provider-beta/v/0.1.0) |
| `@howaboua/pi-roam-grok-tools` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-grok-tools/v/0.1.0) |
| `@howaboua/pi-roam-guardian` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-guardian/v/0.1.0) |
| `@howaboua/pi-roam-live-voice` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-live-voice/v/0.1.0) |
| `@howaboua/pi-roam-mcp` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-mcp/v/0.1.0) |
| `@howaboua/pi-roam-reactions` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-reactions/v/0.1.0) |
| `@howaboua/pi-roam-subdir-agents` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-subdir-agents/v/0.1.0) |
| `@howaboua/pi-roam-suggestions` | 0.1.0 | Roam 插件 | [npm](https://www.npmjs.com/package/@howaboua/pi-roam-suggestions/v/0.1.0) |
