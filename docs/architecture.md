# 仓库架构

## 源码与职责

`packages/*` 包含九个独立扩展、原生技能包 `@thelya/pi-pstack` 和可选整合包 `@thelya/pi-extensions`，均使用 `@thelya/*` 作用域发布。Ask、Codex Provider、GitHub Watch、Live Voice 和 Reactions 使用锁定的 `@howaboua/*` npm 包。根包协调构建和验证，不注册 Pi 资源。版本和固定提交见[来源索引](../UPSTREAM.md)。

| 包 | 拥有 | 依赖边界 |
| --- | --- | --- |
| pi-codex-conversion | Codex 工具定义与执行、提示、trace、Notebook、默认工具卡和资源清理 | Pi host 与 Codex Wire；Provider 可独立启用 |
| pi-codex-provider | Codex 传输、重放、原生压缩、缓存与用量 | Pi host 与 Codex Wire；不要求启用 Conversion |
| pi-live-voice | 实时语音、听写与 LAN 遥控；独立语音设置 | Pi host 与 npm 运行依赖；不要求启用 Conversion 或 Provider |
| pi-ask | 问卷与交互状态 | 可选接入 Conversion 公共协议 |
| pi-codex-imagegen | 图像请求、产物与工具 | 可选接入 Conversion 公共协议 |
| pi-agent-comms | Notes、历史检索、上下文窗口、共享任务板与只读 Web 查看器 | Agent Comms Core、better-sqlite3 / Node SQLite；可选接入 Conversion 与 Provider |
| pi-shepherdr | Herdr Core fleet、agent 工具、profiles 与共享上下文 | Herdr Core 与 Codex Wire；可选接入 Conversion 与 Agent Comms |
| pi-auto-trees | marker/prime/end 会话流程 | 可选接入 Conversion 公共协议 |
| pi-suggestions | 下一步用户请求草稿、空编辑器展示与预测请求清理 | Pi host；可选使用 Notes 窗口投影和 Shepherdr worker 识别 |
| pi-github-watch | 当前会话的 GitHub Issue、PR 反馈与 Actions 监控、通知和清理 | 已认证的 gh CLI；可选接入 Conversion 公共协议 |
| pi-reactions | 已完成回复的反馈行、选择记录与投递 | Pi 会话条目；可选接入 Conversion 开发者消息和 Notes 换窗准备协议 |
| pi-ui | Thinking、Footer、活动完成提示、置顶用户消息、自动命名与 `/rename` | Pi host，不接管工具或修改主会话消息 |
| pi-session-recap | TUI 手动/空闲 recap、历史裁剪、临时卡片与请求清理 | 公开 Pi host API；通过模型注册表发起独立摘要请求 |
| pi-schedule | 当前会话的计时器、cron 通知、取消与任务面板 | 公开 Pi 消息与会话生命周期；Croner 仅计算日历日期 |
| pi-pstack | 原生技能、playbook、原则、角色参考和辅助脚本 | 通过 `pi.skills` 加载，无扩展入口 |
| pi-extensions | 十四个扩展的转发入口 | workspace 与锁定的 npm 运行依赖；调用成员公开导出 |

跨包使用公开导出。运行时由 Pi 提供宿主 peer，工具 schema 使用 Pi 原生 schema 包。Codex Wire 提供共享协议，Agent Comms Core 执行 Board 的 SQLite 操作，Live Voice 的运行依赖提供浏览器集成。这些库不作为独立入口登记。

每个整合包入口转发一个成员的公开默认入口，资源过滤由 Pi 处理。依赖存在不代表扩展已启用；登记限制和更新提示见[整合包 README](../packages/pi-extensions/README.md)。

Shepherdr 通过 Agent Comms 的公开接口接入共享上下文和 Board，通过 Codex Wire 传递代理关系。Codex Provider 可直接与 Agent Comms 协调压缩和开发者消息，不需要启用 Conversion。

## 工具卡

Conversion 保留上游渲染、预览和 Display 默认值，使用宿主 pending/success/error 背景与 padding。脚本、输出及每次嵌套调用独立点击展开，重复调用同一工具也不连动。Ctrl+O 的宿主全局切换清除局部选择，重绘、流式更新和主题变化保留选择。补丁沿用原 renderer 和执行前缓存。

组件只保留展开选择和当前 `invalidate` 回调，不捕获完整宿主 context 或串联 `lastComponent`；完整 trace 快照中消失的调用及时清理。普通嵌套调用沿用各工具的渲染。嵌套 `view_image` 只显示标题、路径和错误，脚本用 `image(...)` 显示的图片由 Pi 绘制。展开操作不改变执行、trace、输出保留或历史 diff。使用规则见 [Conversion README](../packages/pi-codex-conversion/README.md)。

## 界面

pi-ui 只在交互 TUI 安装展示。Footer 使用公开 `setFooter` 和事件增量维护用量，[Git 状态](../packages/pi-ui/README.md#git-状态)按事件异步获取；render 只读快照。用量历史只在启动、分支切换和压缩时重建。

Thinking 和 fullscreen 置顶没有公开 renderer 入口。包内适配只装饰宿主 Thinking 子组件并合成置顶行与点击定位；能力缺失只停用该项并告警。Thinking 按连续 reasoning run 显示标题、预览和局部展开，保留宿主 Ctrl+T。动画只请求重绘，不扫描会话历史或重建消息。耗时写入非模型上下文的元数据，按分支恢复。

活动完成使用公开 entry renderer，`agent_settled` 后追加一条包含净工作耗时与结束时刻的非模型上下文记录；Footer 不为此启动计时器。会话命名通过公开模型和会话接口发起独立请求，不修改主会话消息。

组件不保留完整事件/渲染 context 或 `lastComponent` 链；布局缓存、展开状态和耗时索引有界。退出、reload 或会话替换时幂等清理计时器、订阅和兼容适配。配置校验和原子写入由 pi-ui 负责。交互及设置见 [pi-ui README](../packages/pi-ui/README.md)。

## 资源与构建

- 工作区保留 Conversion 的原生 Rust 源码（`packages/pi-codex-conversion/src/tools/rust/`）；打包产物交付预构建的原生二进制、WASM、Code runtime 资源与许可，不包含 Rust 源码。Code、VM Code 和 TS Notebook 按需准备运行时。上游 legacy CDP 示例默认停用，见[示例 README](../packages/pi-codex-conversion/examples/custom-tools/browser/README.md)。
- Codex Provider 的 npm 包提供已构建 JS 入口和压缩所需的 `vendor/js-tiktoken/`。Live Voice 的 npm 包提供 TS 入口、音频助手和 Node `host-settings` 导出，语音运行时按需加载。
- Agent Comms 交付 TS 入口、历史检索 worker 和 Board 查看器。Notes 在 Node 下使用 better-sqlite3，在 Bun 下使用内置 SQLite；Board 和查看器使用 Node SQLite。
- pi-ui 构建为去除类型的 `dist/index.ts` 单入口。宿主导入保持 external；TS 入口保留 Pi loader 的实际组件绑定。消费者使用 `types/index.d.ts`。
- Recap 和 Schedule 使用独立 TS 入口。Recap 卡片只存在于内存，不持久化或进入上下文；Schedule 自己拥有当前会话的计时资源。Suggestions 交付 TS 入口、Markdown 默认指令与原生 ESM 清理模块。Ask、Imagegen、Shepherdr、Auto Trees 和 GitHub Watch 使用 TS 入口及各自的包资源。
- pi-pstack 不需要构建。技能、角色、辅助脚本、资料及两份许可由该包交付，不并入 pi-extensions。

构建命令、定向检查和原生验证见[开发流程](development.md#工具链与命令)。

## 完整安装工作区

```text
~/.pi/pi-Serraly/
  package.json
  bun.lock
  scripts/、docs/、test/  完整仓库源码
  packages/             11 个 workspace 包
  node_modules/         锁定的 npm 扩展及其他 Bun 依赖
```

所有包共用一个独立安装工作区，Git 历史只在开发仓库。运行依赖树不携带物理 Pi host。准备、更新与回滚见[本地安装工作区](development.md#本地安装工作区)。

## 固定版本运行树

```text
<release>/
  package.json
  bun.lock
  release.json
  packages/<包名>/       清单允许的源码、dist、许可与资源
  node_modules/          锁定的 npm 依赖及树内 workspace 链接
```

快照从已构建产物和离线缓存组装。`release.json` 记录根版本和成员身份，保留已交付成员之间的 peer 链接，不携带物理 Pi host、开发工具或指回开发树的链接。命令和设置切换见[可选整仓 Release](development.md#可选整仓-release)。

## 文档边界

[README](../README.md) 是入口索引；本文记录职责、宿主契约与产物；[开发文档](development.md) 记录操作步骤。使用和许可分别由各包 README 与许可文件说明。[根 UPSTREAM.md](../UPSTREAM.md) 记录版本、固定来源和第三方归属；七个上游衍生包的 `CHANGELOG.local.md` 只记录差异背景与当前仍保留的适配。
