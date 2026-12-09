# 开发、验证与本地交付

## 工具链与命令

Node ≥24.0、Bun 1.4.2、Pi 1.8.0。静态检查使用 Oxfmt、类型感知 Oxlint 和 tsrs；Codex Conversion 使用 tsc 生成 JavaScript 和类型声明。根命令保留隔离的 build/check/test 流程，不采用上游全仓发布框架。依赖只在安装阶段访问 registry：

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
bun run release -- --output /absolute/path/to/new-release
```

build 构建 `pi-codex-conversion`、`pi-agent-comms`（Board 查看器）和 `pi-ui`；`--package` 只构建选定包及其 workspace 构建依赖。pi-pstack 无需构建，锁定的 npm 扩展使用已发布的产物。test:packages 只运行包测试；test 运行包和集成测试，`--package` 运行选定包测试及对应集成测试（conversion 的工具卡/工具接入、pi-ui 的宿主展示）。verify 按 build → check → test 执行一次。检查和测试不修复产物。

完整 `check` 执行各包静态检查及根 `scripts/`、`test/` 下 `.mjs` 文件的语法、格式和类型感知 lint。仓库检查验证根 Pi 资源为空，核对成员清单、转发入口和集成测试的注册清单，并只用[根 UPSTREAM.md](../UPSTREAM.md)核对包版本。

`bun run sync:audit`（`node scripts/sync-audit.mjs`）离线核对根 UPSTREAM.md 和清单中的工作区版本与 npm 固定版本，并检查 `bun.lock` 是否存在。源码基线的 GitHub 链接必须与显示的仓库和完整提交哈希一致，不同来源不能重复使用同一仓库和提交。本地差异至少要有一个非空列表项，代码围栏和 HTML 注释中的示例不计入。使用 `node scripts/sync-audit.mjs --json` 输出结构化结果；审计不检查远端更新。

离线 npm packlist 检查要求各包包含 `LICENSE`，扫描打包文件中可识别的绝对主目录路径，允许白名单中的示例用户名和六个 SHA-256 固定的原生二进制例外。检查还验证 PCC 原生工具及 `apply_patch` 来源记录齐全、二进制文件头与目标平台匹配。测试源码读取检查覆盖根测试、包测试和 skill 的 `scripts/test/`；Git 工作区扫描已跟踪文件，无 Git 的工作区按相同范围扫描磁盘。

`--package` 运行指定包检查和根语法；完整 check 和指定 `pi-codex-conversion` 时均运行 PCC 离线校验。Code Mode host 离线校验仅检查本地固定表的结构、URL 和 SHA-256 格式；下载产物的完整性由 PCC 的 `verify:code-mode-host-assets` 在线检查。

多个包的测试并行运行，日志按包顺序输出；单包测试实时输出。集成测试文件由 Node 并行运行。Statechart 的快速和完整测试命令见 [pi-pstack 开发文档](../packages/pi-pstack/README.md#development)。

修改 [.oxlintrc.json](../.oxlintrc.json) 的 import 规则时，同步检查基础与局部配置。局部覆盖会替换整条规则，须从受影响的包目录验证。

单包修改先运行对应的 build/check/test；跨包依赖、构建、安装或 release 工具改变时运行 `npm run verify`。

不使用 Changesets、全仓发布工作流或 npm 发布命令。原生源码改变时显式运行 conversion 对应构建脚本，普通 TS 构建不重新编译跨平台原生程序。

原生与交叉目标构建参数由 [Bundled native builds](../packages/pi-codex-conversion/src/tools/native/README.md) 持有；apply_patch 的响应协议与 provenance 见 [Native patch response](../packages/pi-codex-conversion/src/tools/apply-patch/README.md)。修改后须重建对应随包产物并验证 provenance，不能只更新源码或摘要。

## Git hooks 与 CI

本地 hooks 默认不启用。在开发仓库执行 `git config core.hooksPath .githooks` 启用，执行 `git config --unset core.hooksPath` 关闭。已有自定义 hooks 路径时，先记录原值，回滚时恢复该值。配置只指定路径，不安装 hooks；含有 `.githooks/` 的 `dev`、功能分支以及合入该目录后的 `main` 才会运行这些 hooks。切换到不含该目录的旧提交时不会运行。

`pre-commit` 禁止直接提交到 `main`，允许 detached HEAD，并用 Oxfmt 检查暂存区中的受管文件。格式有误时，修正后只重新暂存要提交的变更。`pre-push` 运行 `node scripts/check.mjs`；仅删除远端引用时跳过检查。全新检出后，先安装依赖并执行 `npm run build` 生成检查所需的构建产物，再使用 `pre-push` 检查。

[Verify 工作流](../.github/workflows/verify.yml) 在 `ubuntu-latest` 和 `windows-latest` 上执行 `npm run verify` 和离线上游审计；离线 release 冒烟测试仅在 `ubuntu-latest` 上运行。推送到 `dev` 或 `main`、以这两个分支为目标的 PR，以及手动触发都会运行；对于推送和 PR，若改动全部匹配 `README.md`、`docs/**`、`**/CHANGELOG*.md` 或 `**/UPSTREAM*.md` 则跳过。仅修改来源记录或 changelog 而被 `paths-ignore` 跳过时，手动执行 `bun run sync:audit`。同一 ref 的后续运行会取消正在进行的验证。

## 测试与隔离

不默认删除现有测试。优先用静态检查和一次性探针，保留静态检查无法捕获的重要行为回归测试。用户或仓库要求时，或已有覆盖会漏掉具体回归时，再增设永久测试。通过公开入口或已有测试接口验证行为，不复制依赖算法，也不固定私有调用顺序。

自动命令使用临时 HOME、XDG 和 PI_CODING_AGENT_DIR；宿主会话及工具执行夹具另用临时工作目录，构建和静态检查在源码包目录运行。环境 allowlist 不携带 provider keys、代理或真实会话路径；Node 网络拒绝覆盖子进程，允许明确本地回环夹具。结束清理自己的文件、计时器、进程和 worker。依赖安装的 registry 访问需要明确授权，其余检查和探针默认离线。

程序化探针可用已发布 Pi 的公开 API 加载实际候选包，检查资源、依赖、注册和合成 session/shutdown，不读取真实凭据或请求真实模型。真实登录、真实模型与外部服务验收必须先获得明确授权，可在方案阶段约定。真实 sandbox 验收是在 Herdr 中连续交互 Pi TUI 并执行工具、使用 guest；程序化探针不能替代它。源码改变后先刷新 guest 候选，再验收；报告未执行或受阻的部分。

完整集成测试分别加载单包入口和独立整合包。macOS/Linux 上还会从本地 Bun 缓存组装真实 workspace release。移动快照后，测试从已打包的 Agent Comms 目录运行 SQLite 查询，并检查原生模块从快照内部加载。运行集成测试前需先构建；release 测试还需准备锁定的缓存依赖，自定义缓存使用 `BUN_INSTALL_CACHE_DIR`。

视觉变化查看隔离 PTY；通过可达性验证回收，不断言固定堆字节数。

pi-ui 的行为测试通过真实 Pi 消息/终端组件、扩展事件和隔离配置文件覆盖展示、历史、交互及清理。编译入口必须经 bundled Pi loader 验证真实宿主组件得到装饰，不能仅在直接导入源码时验收；流式回收测试确认旧帧和启动 context 可回收。动画检查不得依靠每帧读取 session 历史。纯展示验收包含明暗主题、窄屏、拖选和宿主快捷键，不请求真实模型；[自动命名](../packages/pi-ui/README.md#自动会话命名)的真实模型验收遵循上述授权要求，在 sandbox TUI 检查模型选择、生成名称、手动改名和会话切换。

pi-session-recap 不需要构建。运行 `bun run check -- --package pi-session-recap` 和 `bun run test -- --package pi-session-recap`；[controller.test.ts](../packages/pi-session-recap/test/controller.test.ts) 已覆盖触发阈值、并发请求、失败重试与假时钟下的状态变化和清理。包测试也覆盖大文本裁剪的 CPU 用时、UTF-8 头尾和字节预算。真实模型及 Herdr TUI 验收仍需明确授权：在 Herdr sandbox 连续执行工具回合，再检查 `/recap` 和空闲摘要。缩短计时只改 sandbox 配置，不改产品默认的 30 分钟。

## 本地安装工作区

使用独立于开发目录的完整安装工作区，例如 `~/.pi/pi-Serraly`。保留完整仓库文件，但不交付 `.git`；Git 历史和提交只保存在开发仓库。不必先创建 release，也不将开发目录登记到真实 Pi。所有包使用同一个安装工作区；扩展可逐包登记或使用可选整合包，[pi-pstack](../packages/pi-pstack/README.md) 单独登记。同步时保留目录中与仓库无关的现有数据。

从开发仓库已验证的源码快照导出到新目录，再按普通 workspace 流程准备依赖和构建。以下示例用于已提交的快照；若要交付未提交修改，须一并导出已验证的修改和新增文件，不能仅使用 `git archive HEAD`：

```sh
# 在开发仓库执行；已有安装更新时使用新的暂存目录，不覆盖运行中的工作区：
install_dir="$HOME/.pi/pi-Serraly"
mkdir "$install_dir"
git archive HEAD | tar -x -C "$install_dir"
cd "$install_dir"
bun install --frozen-lockfile --ignore-scripts
bun run build
# 构建后移除开发依赖树，再准备不含物理 Pi host 的运行依赖：
find packages -name node_modules -prune -exec rm -rf {} +
rm -rf node_modules
bun install --production --omit peer --frozen-lockfile --ignore-scripts --linker hoisted
# 获得真实设置变更授权、验证备份和恢复后，按需登记 workspace 包：
pi install ~/.pi/pi-Serraly/packages/pi-codex-conversion
pi install ~/.pi/pi-Serraly/packages/pi-ui
pi install ~/.pi/pi-Serraly/packages/pi-session-recap
# 锁定的 npm 扩展从同一安装工作区的 node_modules 按需登记：
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-ask
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-codex-provider
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-github-watch
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-live-voice
pi install ~/.pi/pi-Serraly/node_modules/@howaboua/pi-reactions
pi list
```

缓存齐全时两次 install 都可加 `--offline`。缓存不足时先申请依赖安装所需的 registry 访问。不要复制开发 node_modules；宿主包由运行中的 Pi 提供，不能把构建用的物理 Pi 副本留在运行依赖树。需要再次构建或检查时，先恢复完整开发依赖，结束后重新准备生产依赖。

Agent Comms 的 Notes 在 Node 下使用 `better-sqlite3@13.2.0`，在 Bun 下使用内置 `bun:sqlite`；Board 和查看器使用 Node SQLite。better-sqlite3 包含 `prebuilds/**`，无需安装脚本即可在支持的平台加载；不能仅以依赖安装成功代替数据库验证。完成开发或生产依赖准备后，在隔离 HOME/config 中执行内存数据库探针，交付离线快照后也从快照中的 Agent Comms 包目录执行同一探针：

```sh
cd packages/pi-agent-comms
node --input-type=module -e 'import Database from "better-sqlite3"; const db = new Database(":memory:"); console.log(db.prepare("select sqlite_version() as sqlite").get()); db.close();'
```

没有匹配预构建的平台需要单独准备该依赖支持的原生构建工具并验证产物；不要盲目信任全部依赖脚本或把其他机器的原生文件复制过来。

Pi 原地加载已登记的本地包，不替它安装依赖或构建。用 `pi remove <source>` 删除登记。在开发仓库更新源码后重新导出；不在安装目录执行 `git pull` 或用 `pi update` 拉取。

更新前保留完整安装工作区的可恢复副本；若原目录仍带 `.git`，先核对未提交文件和未发布提交已在开发仓库保存，再移除安装目录的 Git 元数据。将已验证源码快照导出到新暂存目录，准备依赖、产物并离线验收，再整体替换安装工作区，保留本地数据。整个工作区作为一个 workspace 更新，可能影响多个已登记包；不按包冻结旧产物。路径不变时无需重写设置，下一次完整启动加载更新。回滚恢复完整安装工作区；如果改过登记路径，还需恢复 settings 备份。

从合并版 PCC 升级到 5.2.0 前，备份全局和受信项目已有的 `pi-codex-conversion.json`、`pi-codex-provider.json` 和 `pi-live-voice.json`。Conversion 保留工具设置，并把旧 Structured 模式迁移到 VM Code。Provider 在各作用域优先读自己的设置，也能读取旧文件中的 Provider 设置；Live Voice 在没有独立配置时读取旧语音配置，首次显式保存才写入自己的文件。要保留原生 Codex 压缩或语音，分别启用 [Codex Provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.0.1) 或 [Live Voice](https://www.npmjs.com/package/@howaboua/pi-live-voice/v/0.1.1)，无需手动复制旧 PCC 配置。回滚时一并恢复对应配置备份。

Windows 的 Bun workspace 链接可能是指向暂存目录的绝对 junction。目录改名后，在最终安装目录重新执行上述生产依赖安装命令，让 Bun 重建链接；不要手工改包导入或保留指回暂存目录的链接。所有平台都必须在最终路径按实际登记的入口及资源过滤做离线加载验证；逐包直接加载通过，不能代替整合包入口的验证。

真实设置切换必须验证备份可原样恢复。若五个 npm 扩展仍登记在旧 workspace 路径，改为上述 `node_modules/@howaboua/` 下的对应路径，保留资源启停过滤及无关配置。Pi 会将本地路径规范化为相对配置目录的 source；`pi config` 显示该原文，实际路径以 `pi list` 为准。验收完成后可清理不再使用的安装目录和备份。

## 可选整合包

[整合包 README](../packages/pi-extensions/README.md) 列出成员、启停方式和更新提示的限制。改用整合包前须获设置变更授权，备份设置并移除成员的单包登记：

```sh
pi install ~/.pi/pi-Serraly/packages/pi-extensions
```

在 `pi config` 中恢复所需的资源过滤，完整重启后检查所选入口。

## Agent Comms 迁移

Agent Comms 将 Notes、History、共享上下文和 Board 作为一个可选扩展提供。包进入工作区并不表示启用；需要这些能力时单独执行 `pi install ~/.pi/pi-Serraly/packages/pi-agent-comms`，或启用整合包中的 Agent Comms 入口。Agent Comms 与 Shepherdr 使用 Pi session ID 作为共享身份；主会话与使用共享上下文的 worker 应一起更新并完整重启，不能混用旧协议。详见 [Agent Comms README](../packages/pi-agent-comms/README.md)。

已有 PCC Notes 配置由 Agent Comms 在自己的设置尚不存在时只读迁移；缺少 Agent Comms 时不会静默关闭旧配置。会话裁剪默认关闭，启用会重写会话 JSONL 且不创建备份；已启用保留策略的 Linux 会话还会在 Pi 退出后自动清理退休空记录，没有额外确认。安装和同步不能替用户开启保留策略；已有策略的影响与平台限制见 [Session pruning](../packages/pi-agent-comms/docs/NOTES.md#session-pruning)。

Agent Comms 的 Notes 模型角色由 `notes-compaction/model-roles.json` 定义，`/roles` 为只读状态视图；代理在 checkpoint 后通过 `new_context({role})` 选择。旧的角色启停和 accept/dismiss 流程已移除，配置格式见 [Notes guide](../packages/pi-agent-comms/docs/NOTES.md)。同步不创建角色、不代替用户选择账号或模型。

## 可选整仓 Release

`scripts/release.mjs` 仅支持 POSIX（macOS/Linux），因为离线不可变快照需要 POSIX 符号链接。Windows 请使用[本地安装工作区](#本地安装工作区)。

先完成 verify，根版本采用新版本号（预览带 prerelease），发布到新路径：

```sh
bun run release
# 默认 ~/.local/share/pi-Serraly/releases/<根版本>
bun run release -- --output /absolute/path/to/new-release
# 另行授权后，逐包装入真实 Pi：
# pi install /absolute/path/to/new-release/packages/pi-codex-conversion
```

release 不构建、不联网、不改真实设置。按各包 files 清单交付源码、产物、许可和资源，检查声明的扩展文件和包含 `SKILL.md` 的技能目录；仅含技能的包不需要扩展入口。清单中的 Pi 资源路径不得包含 NUL 字节。可选的 `pi.prompts` 和 `pi.themes` 必须声明包内的 `./` 路径，不接受 glob、过滤器或 `..`；目标必须是对应的 `.md`、`.json` 文件或含此类文件的目录。每个成员仍需扩展或技能入口。从本地 Bun 缓存安装锁定生产依赖，保留已交付成员之间的 peer 导入链接，排除物理宿主 peer 与开发工具；缺缓存或产物即失败。同级临时目录完成组装再发布，拒绝覆盖、开发树内目标和向外链接。

真实切换遵循上述授权和 settings 备份要求；只改选定包路径，下一次完整启动加载新版本。回滚恢复 settings 备份指回旧 release，不覆写版本、不自动 reload 或终止会话。

## 手动同步上游

只同步 `pi-codex-conversion`、`pi-shepherdr`、`pi-agent-comms` 和 `pi-pstack`。前三个跟踪 Howaboua Agent Stuff，pstack 跟踪 Cursor Plugins。

1. 先运行 `bun run sync:audit`（`node scripts/sync-audit.mjs`）。从[根 UPSTREAM.md](../UPSTREAM.md)核对当前固定提交，结合包的 `CHANGELOG.local.md`，选定新提交后逐包做三方对比。
2. 核对 peer/运行依赖、Pi/Node 基线、原生程序、WASM、profiles、远端脚本、许可和新增跨包引用。
3. 手动合入所需变更，上游已覆盖的修复优先采用上游；保留未覆盖的修复、局部点击展开和生命周期约束。渲染主体及 Display 默认值跟随上游，不恢复未迁入包工作流。
4. 在根 UPSTREAM.md 更新固定来源和版本；在 `CHANGELOG.local.md` 更新仍保留的差异及原因，删除已吸收或不再保留的条目。原始 `CHANGELOG.md` 保留上游发布历史。
5. 依赖有变更时更新 Bun 锁文件。运行相关检查和 `npm run verify`，再按[安装工作区流程](#本地安装工作区)交付或创建[整仓快照](#可选整仓-release)。

上游个人工作流不是本仓配置。各包已有配置/数据的运行行为沿用上游；工程迁移不读取或重写真实用户状态。
