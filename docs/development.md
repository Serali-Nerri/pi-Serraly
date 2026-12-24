# 开发、验证与交付

## 工具链与命令

Node ≥26.15.1、Bun 1.5.0、Pi / Pi Roam 1.11.0。静态检查使用 Oxfmt、类型感知 Oxlint 和 tsrs；Codex Conversion 使用 tsc 生成 JavaScript 和类型声明。build/check/test 不访问 registry；安装依赖和 npm 发布是独立步骤：

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
bun run check
bun run test:packages
npm test
npm run verify
bun run sync:audit
bun run build -- --package pi-codex-conversion
bun run check -- --package pi-codex-conversion
bun run test -- --package pi-codex-conversion
```

build 构建 `pi-codex-conversion`、`pi-agent-comms`（Board 查看器）和 `pi-ui`，为其他跨端包准备共享源码；`--package` 只构建选定包及其 workspace 构建依赖。pi-pstack 无需构建，锁定的 npm 扩展使用已发布的产物。test:packages 只运行包测试；test 运行包和集成测试，`--package` 运行选定包测试及对应集成测试（conversion 的工具卡/工具接入、pi-ui 的宿主展示）。verify 按 build → check → test 执行一次。检查和测试不修复产物。

规则检查与离线审计机制见 [AGENTS.md](../AGENTS.md#rule-enforcement)。`bun run sync:audit` 支持 `--json` 输出结构化结果，不检查远端更新。`--package` 运行指定包检查和根语法；完整 check 和指定 `pi-codex-conversion` 时验证 6 个平台的 `exec_bridge`、可执行位和 Bash WASM 的 SHA-256。完整检查还核对打包文件、原生文件头、私有路径、插件身份及全部上游版本。

多个包的测试并行运行，日志按包顺序输出；单包测试实时输出。集成测试文件由 Node 并行运行。Statechart 的快速和完整测试命令见 [pi-pstack 开发文档](../skills/pstack/README.md#development)。

修改 [.oxlintrc.json](../.oxlintrc.json) 的 import 规则时，同步检查基础与局部配置。局部覆盖会替换整条规则，须从受影响的包目录验证。

单包修改先运行对应的 build/check/test；跨包依赖、构建、安装或 npm 发布工具改变时运行 `npm run verify`。

普通 TS 构建不重新编译跨平台原生程序。

执行桥使用 [PCC 原生构建脚本](../pi/extensions/codex-conversion/scripts/build-native-tool-binary.mjs)，目标与包内路径见[平台表](../pi/extensions/codex-conversion/scripts/bundled-codex-tool-binaries.mjs)。原生源码有变化时须按平台重建并核对来源，不更改助手路径来绕过验收。补丁与图片处理已改为 TypeScript，来源见 [UPSTREAM.md](../UPSTREAM.md#源码基线)。

## 共享代码与 Roam 检查

共用逻辑改 `shared/`，仅终端共用的改 `pi/shared/`。映射和 PCC 工具契约见 [shared-sources.mjs](../scripts/shared-sources.mjs)。`bun run sync:shared` 刷新两端四对包的 `src/shared/`（Pi）和 `shared/`（Roam）。这些目录会被替换，不在 Git 中维护。包级 `build` 或 `check` 会准备对应副本；发布脚本打包前再次同步，检查归档内含真实文件。共享源变更后把两个宿主一起构建和验证。

Roam 不发布编译副本。插件用 `plugin.json` 标识，和 `package.json` 版本相同；`@thelya` 只影响 npm 来源。执行 `bun run check -- --package pi-roam-codex-conversion` 可单独运行类型、格式、Lint、官方 `pi-roam plugin check` 与独立打包检查。完整检查也对 15 个上游 npm 包运行官方检查。发布包不带开发用 tsconfig 和插件名含连字符会产生提示，保留原始标识，不能据此改名。

## Git hooks 与 CI

本地 hooks 默认不启用，规则明细见 [AGENTS.md](../AGENTS.md#rule-enforcement)。执行 `git config core.hooksPath .githooks` 启用，执行 `git config --unset core.hooksPath` 关闭；已有自定义 hooks 路径时先记录原值，回滚时恢复。`pre-commit` 允许 detached HEAD，格式报错修正后只重新暂存要提交的变更。

[Verify 工作流](../.github/workflows/verify.yml) 推送到 `dev` 或 `main`、以这两个分支为目标的 PR 以及手动触发都会运行，同一 ref 的后续运行会取消正在进行的验证。若改动全部匹配 `README.md`、`docs/**`、`**/CHANGELOG*.md` 或 `**/UPSTREAM*.md`，推送和 PR 触发会跳过，此时手动执行 `bun run sync:audit`。

## 测试与隔离

测试保留原则、离线隔离、真实模型授权与 Herdr 沙箱验收要求见 [AGENTS.md](../AGENTS.md#validation)。

完整集成测试用已发布的 Pi 分别加载单包入口和独立整合包，并在 Node 中从 `pi/extensions/agent-comms` 加载 `better-sqlite3` 打开 `:memory:` 数据库查询 SQLite 版本。运行集成测试前需先构建。

视觉变化查看隔离 PTY；通过可达性验证回收，不断言固定堆字节数。

pi-ui 的编译入口必须经 bundled Pi loader 验证真实宿主组件得到装饰，不能仅在直接导入源码时验收；纯展示验收包含明暗主题、窄屏、拖选和宿主快捷键，不请求真实模型。[自动命名](../pi/extensions/ui/README.md#自动会话命名)的真实模型验收在 sandbox TUI 检查模型选择、生成名称、手动改名和会话切换。

pi-session-recap 无需构建，运行 `bun run check -- --package pi-session-recap` 和 `bun run test -- --package pi-session-recap`。真实模型及 Herdr TUI 验收在 sandbox 连续执行工具回合后检查 `/recap` 和空闲摘要；缩短计时只改 sandbox 配置，不改产品默认的 30 分钟。

## npm 发布

公共 npm 只发布 `pi/extensions/*`、`pi/bundles/*`、`roam/plugins/*` 和 `skills/*` 下的 15 个 `@thelya/*` 包，根包保持私有。不使用 Changesets 或自动改版本的工具。发布仅含本仓改动的新版本时，按 SemVer 递增补丁号。更新包清单和 [UPSTREAM.md](../UPSTREAM.md#工作区包) 中的版本，并重新同步 `bun.lock`；跟踪上游的包若版本高于上游基线，在版本栏追加 `；上游 x.y.z`。

整合包在发布时将九个 `workspace:*` 依赖写为精确版本；要让整合包采用新的成员版本，须一并更新整合包自己的版本。整合包的 8 个上游扩展、独立可选的 MCP 和 Web Run、15 个上游 Roam 插件及两个运行库仍使用 `@howaboua/*`，共享协议名不随包名变化。

上游 Ask、Imagegen、Google Interactions、Reactions、MCP 和 Web Run 声明的可选 PCC peer 是 `@howaboua/pi-codex-conversion`。根工作区、终端整合包和独立 PCC 包都用 `optionalDependencies` 的 npm 别名把该导入指向同版 `@thelya/pi-codex-conversion`。这是给扩展解析公共接口用的，不要把别名再登记一次。更新 Conversion 版本时，同步三份清单的别名和内部 `devDependencies` 的精确版本。验收时在仓库外分别验证逐包和整合包安装，避免根目录的别名掩盖遗漏。

先运行 `npm run verify` 和 `bun run sync:audit`。在本地离线试打包（需要 `tar`）：

```sh
npm run publish:npm -- --dry-run --skip-registry-check
```

脚本先检查全部清单和 tarball，再按依赖及 peer 依赖顺序处理，整合包最后。正常发布会查询 npm：已有相同版本则跳过，仅在查询返回 `E404` 时尝试发布，其余查询错误中止。离线 dry run 不查询版本，也不上传 tarball。

[Publish npm 工作流](../.github/workflows/release.yml) 在 `main` 的发包相关文件变更后自动运行，也可手动触发并选中 `dry_run`（默认关闭）。工作流安装锁定依赖、运行完整验证及上游审计，再用 Node 26.15.1 自带的 npm（须 ≥11.5.1）发布。手动 dry run 不上传，但仍查询 npm 上的版本。

发布仅使用 GitHub Actions OIDC 进行 [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers)：工作流授予 `id-token: write`，无需配置 npm 发布 token secret，也不为 `actions/setup-node` 设置 `registry-url`。在 npmjs.com 上为每个包分别配置 GitHub Actions Trusted Publisher，填写本仓库的所有者和仓库名，工作流文件名填 `release.yml`。从公开仓库发布公开 npm 包时，npm 自动生成 provenance，无需传 `--provenance`。

包发布后可用 `pi install npm:@thelya/pi-codex-conversion` 等命令逐包登记，或选择 `pi install npm:@thelya/pi-extensions`，两种方式不要混用同一个扩展。`@thelya/pi-pstack` 仅提供技能，需单独登记。同名 npm 包用 `pi update` 更新，换名的包见[旧版终端扩展迁移](#旧版终端扩展迁移)；从本地路径迁移时先备份设置及资源过滤，移除旧的登记，再安装 npm 包并恢复过滤。未发布的源码可继续用下述本地流程。

## 本地安装工作区

使用独立于开发目录的完整安装工作区，例如 `~/.pi/pi-Serraly`。保留完整仓库文件，但不交付 `.git`；Git 历史和提交只保存在开发仓库。不将开发目录登记到真实 Pi。所有包使用同一个安装工作区；扩展可逐包登记或使用可选整合包，[pi-pstack](../skills/pstack/README.md) 单独登记。同步时保留目录中与仓库无关的现有数据。

```text
~/.pi/pi-Serraly/
  package.json
  bun.lock
  scripts/、docs/、test/  完整仓库源码
  pi/                   终端扩展、整合包及 Pi 专属共享实现
  roam/                 四个源码插件和检查脚本
  skills/               Pstack
  shared/               两端共享的原始实现
  node_modules/         锁定的 npm 扩展及其他 Bun 依赖
```

把开发仓库中已验证的源码导出到新目录，再按普通 workspace 流程准备依赖和构建。以下示例导出已提交的 `HEAD`；若要交付未提交修改，须一并导出已验证的修改和新增文件，不能仅使用 `git archive HEAD`：

```sh
# 在开发仓库执行；已有安装更新时使用新的暂存目录，不覆盖运行中的工作区：
install_dir="$HOME/.pi/pi-Serraly"
mkdir "$install_dir"
git archive HEAD | tar -x -C "$install_dir"
cd "$install_dir"
bun install --frozen-lockfile --ignore-scripts
bun run build
# 构建后移除开发依赖树，再准备不含物理 Pi host 的运行依赖：
find pi roam skills -name node_modules -prune -exec rm -rf {} +
rm -rf node_modules
bun install --production --omit peer --frozen-lockfile --ignore-scripts --linker hoisted
# 获得真实设置变更授权、验证备份和恢复后，按需登记 workspace 包：
pi install ~/.pi/pi-Serraly/pi/extensions/codex-conversion
pi install ~/.pi/pi-Serraly/pi/extensions/github-watch
pi install ~/.pi/pi-Serraly/pi/extensions/ui
pi install ~/.pi/pi-Serraly/pi/extensions/session-recap
# 锁定的 npm 扩展从同一安装工作区的 node_modules 按需登记：
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-ask
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-codex-provider
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-live-voice
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-reactions
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-google-interactions-provider-beta
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-subdir-agents
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-codex-imagegen
# 始终放在同一批登记的其他会话写入者之后
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-suggestions
pi list
```

缓存齐全时两次 install 都可加 `--offline`。缓存不足时先申请依赖安装所需的 registry 访问。不要复制开发 node_modules；宿主包由运行中的 Pi 提供，不能把构建用的物理 Pi 副本留在运行依赖树。需要再次构建或检查时，先恢复完整开发依赖，结束后重新准备生产依赖。

Agent Comms 的 Notes 在 Node 下使用 `better-sqlite3@13.2.0`，在 Bun 下使用内置 `bun:sqlite`；Board 和查看器使用 Node SQLite。better-sqlite3 包含 `prebuilds/**`，无需安装脚本即可在支持的平台加载；不能仅以依赖安装成功代替数据库验证。完成开发或生产依赖准备后，在隔离 HOME/config 中执行内存数据库探针：

```sh
cd pi/extensions/agent-comms
node --input-type=module -e 'import Database from "better-sqlite3"; const db = new Database(":memory:"); console.log(db.prepare("select sqlite_version() as sqlite").get()); db.close();'
```

没有匹配预构建的平台需要单独准备该依赖支持的原生构建工具并验证产物；不要盲目信任全部依赖脚本或把其他机器的原生文件复制过来。

Pi 原地加载已登记的本地包，不替它安装依赖或构建。用 `pi remove <source>` 删除登记。在开发仓库更新源码后重新导出；不在安装目录执行 `git pull` 或用 `pi update` 拉取。

更新前保留完整安装工作区的可恢复副本；若原目录仍带 `.git`，先核对未提交文件和未发布提交已在开发仓库保存，再移除安装目录的 Git 元数据。将已验证的源码导出到新暂存目录，准备依赖、产物并离线验收，再整体替换安装工作区，保留本地数据。整个工作区作为一个 workspace 更新，可能影响多个已登记包；不按包冻结旧产物。路径不变时无需重写设置，下一次完整启动加载更新。回滚恢复完整安装工作区；如果改过登记路径，还需恢复 settings 备份。

Windows 的 Bun workspace 链接可能是指向暂存目录的绝对 junction。目录改名后，在最终安装目录重新执行上述生产依赖安装命令，让 Bun 重建链接；不要手工改包导入或保留指回暂存目录的链接。所有平台都必须在最终路径按实际登记的入口及资源过滤做离线加载验证；逐包直接加载通过，不能代替整合包入口的验证。

真实设置切换必须验证备份可原样恢复。旧 `packages/pi-<短名>` 路径按[工作区清单](../UPSTREAM.md#工作区包)切换到 `pi/extensions/<短名>`、`pi/bundles/extensions` 或 `skills/pstack`。Imagegen 和 Suggestions 改为 `node_modules/@howaboua/` 中的上游包；保留原资源过滤和无关设置，不能让新旧入口一起注册。若改用可选整合包（成员与限制见 [@thelya/pi-extensions README](../pi/bundles/extensions/README.md)），先备份设置并移除成员单包登记，再执行 `pi install ~/.pi/pi-Serraly/pi/bundles/extensions`，在 `pi config` 恢复所需资源过滤并完整重启。Pi 会将本地路径规范化为相对配置目录的 source；`pi config` 显示该原文，实际路径以 `pi list` 为准。验收完成后可清理不再使用的安装目录和备份。

### Roam 来源

在运行中的 Pi Roam 上使用[插件清单](../roam/README.md)所列的独立 npm 来源；不要用 `pi install` 或终端整合包注册。源码包发布前，可从已构建的完整安装工作区用 `bun pm pack --ignore-scripts --destination <暂存目录>` 在相应插件目录生成 tarball。解到独立的部署目录后，在该目录用 `bun install --production --omit peer --ignore-scripts --linker hoisted` 准备运行依赖；不要把开发目录的 `node_modules` 软链接带过去。通过 `pi-roam plugin check <目录>` 后，获授权才可执行 `pi-roam plugin install <目录>`。目录来源的依赖由使用者维护，SDK 和 React 由宿主提供。升级前先核对 `pi-roam plugin sources`，避免为同一运行时名称添加两个来源。

## 旧版终端扩展迁移

`pi update` 不会把 `@thelya` 自动换成 `@howaboua`。先用 `pi list` 确认来源和登记范围，备份相应的设置文件、资源过滤和 Pi 代理目录中的 `imagegen.json`（如有），确认可恢复。只迁移原来启用的包。

- 旧版 Imagegen 若设置过 `api.provider`、`api.baseUrl` 或自定义 `api.model`，即使选择 Codex，新包也可能在注册 `/imagegen` 前拒绝加载。保留备份，把不兼容的 `imagegen.json` 移出代理目录。重启后用 `/imagegen` 重新选择访问方式和模型，确认计费方式后再使用。不要把旧网关字段复制回来。
- 下例适用于全局逐包登记。卸载时用 `pi list` 中的旧来源，项目范围用相同范围的命令。若只用了整合包，更新整合包即可，不另装成员。Suggestions 要在其他会写入会话的扩展之后加载。

```sh
pi remove npm:@thelya/pi-codex-imagegen
pi remove npm:@thelya/pi-suggestions
pi install npm:@howaboua/pi-codex-imagegen@0.0.22
pi install npm:@howaboua/pi-suggestions@0.0.7
```

用 `pi config` 恢复资源过滤，完整重启后核对 `pi list`，确保没有新旧来源并存。回滚时恢复原登记、版本、资源过滤和配置备份。

## 升级与默认值

- **PCC 5.x → 6.1**：见[迁移说明](../pi/extensions/codex-conversion/README.md#upgrading-from-5x)。统一为 Cells 和项目级 PCC Notebook，不再选择 TS Notebook 等模式；支持的环境默认开启 Notebook。旧笔记本不再载入，也不删除。`/notebook convert` 仅生成待确认的迁移提示。使用过旧 Psychoscript profile 的项目，升级前记下原名，运行 `/notebook convert 原名`，大小写要一致。`view_media` 替代 `view_image`、`read_audio`，按模型能力和格式准备 `ffmpeg`；`/persistent` 需手动开启。继续使用加密 Codex V2 检查点的会话须启用 Codex Provider。
- **Codex Provider**：未设置时开启智能预热，V2 压缩保留 16K 用户消息。Pi 运行时，Reset Credits 默认在到期前 15 分钟自动兑换，即使仍有额度；可在 `/openai-codex` 修改或关闭。
- **Google Interactions**：使用 Google AI Studio 密钥或 `/login google-ai-ultra`，支持的 Gemini Interactions 模型通过 `attach_media` 读取原始媒体，接替 PCC 的 `view_media`。`/google-usage` 查看 Ultra 用量。普通 Google 模型和 Vertex AI 不因此切换接口。
- **Imagegen**：不再维护本地网关和自定义模型逻辑。Pi 的 `/imagegen` 可选择默认 Codex OAuth 或独立计费的 OpenAI API，Roam 在插件设置选择。聊天 Provider 的扩展增强不表示图片请求也走同一路线；两种认证不自动互相回退。Pi 自定义地址使用 HTTPS，不含凭据、查询或片段。
- **Suggestions**：未设置且无继承值时默认启用，通常跟随当前模型。沿用已有开关、模型、推理强度和指令。即使指定了固定模型，只要实际 Provider 和模型相同且满足缓存等条件，也可能重发上一请求的上下文、回答、工具结果与草稿指令；否则使用摘录。两条路径均可能消耗额外额度，未采纳也可能计费。Pi 用 `/suggestions` 关闭，Roam 使用插件设置。接受草稿仅填入编辑器；Pi 使用右方向键，Tab 不变。最后加载可避免 `pi-ui` 写入计时导致误取消，但自动命名或其他异步元数据仍可能让当轮建议失效。Roam 按对话生成；[换窗与关闭设置的边界](../roam/README.md#上游发布包)与 Pi 不同。
- **Live Voice**：Codex Live 与 GPT Live (API) 直接向 Pi 交接请求，取消独立任务模型与推理设置，使用 Stop 结束通话。两者使用 GPT-Live 1.2；Gemini 用 `gemini-live-1` 通话、`gemini-transcribe-live-1` 听写。交接音频默认关闭。
- **Ask、Reactions**：Ask 拒绝空问题与重复选项。新安装时 Push、Verify 可在空闲时启动回合，已有 `reactions.json` 保持不变。

## Agent Comms 迁移

升级到 Agent Comms 0.2.0 时，在 Code Mode 和 Notebook 中直接读取 `await tools.board(args)` 返回的对象，移除外层 `JSON.parse()`。原生 `board` 仍返回 JSON 文本。见 [Board 调用说明](../pi/extensions/agent-comms/docs/BOARD.md#board-settings)。

Agent Comms 与 Shepherdr 使用 Pi session ID 作为共享身份；主会话与使用共享上下文的 worker 应一起更新并完整重启，不能混用旧协议。使用方式、配置迁移与功能说明见 [Agent Comms README](../pi/extensions/agent-comms/README.md) 和 [Notes guide](../pi/extensions/agent-comms/docs/NOTES.md)。

未设置时，Notes 面向所有模型开启，Board 使用本地模式；新 Agent 默认可共享上下文，普通摘要压缩和 Board 自动摘要默认关闭。空闲换窗在下一次符合条件的输入时检查，任务完成后换窗仍需有效检查点。已有设置遵循上游的逐项回退规则。

安装和同步不得替用户开启会话裁剪保留策略（详见 [Session pruning](../pi/extensions/agent-comms/docs/NOTES.md#session-pruning)），也不得替用户创建 `notes-compaction/model-roles.json` 角色或选择账号和模型。

## 手动同步上游

以[工作区包表](../UPSTREAM.md#工作区包)为准。PCC、Agent Comms、Better Skills 跟踪上游两端及共享实现，Shepherdr 只跟踪 Pi 端；Pstack 单独跟踪 Cursor Plugins。GitHub Watch 以本地设计为准，按需吸收上游新增能力。锁定 npm 的项目只更新版本并验证集成，不复制源码。

1. 先运行 `bun run sync:audit`（`node scripts/sync-audit.mjs`）。从[根 UPSTREAM.md](../UPSTREAM.md)核对当前固定提交，结合包的 `CHANGELOG.local.md`，选定新提交后逐包做三方对比。
2. 核对 peer/运行依赖、Pi/Node 基线、原生程序、WASM、profiles、远端脚本、许可和新增跨包引用。
3. 手动合入所需变更，上游已覆盖的修复优先采用上游；保留未覆盖的修复、局部点击展开和生命周期约束。渲染主体及 Display 默认值跟随上游，不恢复未迁入包工作流。
4. 在根 UPSTREAM.md 更新固定来源和版本；在 `CHANGELOG.local.md` 更新仍保留的差异及原因，删除已吸收或不再保留的条目。原始 `CHANGELOG.md` 保留上游发布历史。
5. 依赖有变更时更新 Bun 锁文件。运行相关检查和 `npm run verify`，再按[安装工作区流程](#本地安装工作区)交付。

上游个人工作流不是本仓配置。各包已有配置/数据的运行行为沿用上游；工程迁移不读取或重写真实用户状态。
