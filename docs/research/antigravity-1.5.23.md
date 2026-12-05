# Antigravity CLI 1.5.23：schedule 与 artifact 的静态行为规格

核查日期：2026-12-03。核查对象为 Google 官方 **1.5.23 mac_arm64** 发行物。本文从该二进制的 Go 函数表、类型元数据和 ARM64 指令恢复行为，供独立实现参考；**没有取得 Google 的 CLI 实现源码，也没有将其称为开源软件**。下文伪代码是对行为的独立表述，不是反编译源码。

## 结论与证据边界

- **[静态实证]** 新的 `oneharness.ScheduleTool` 与较早的 `cortex.ScheduleSubHandler` 是两条不同的注册、参数解析和执行路径。前者有 `ExactTiming`、稳定 jitter 和 `Execute` / `Continue` 状态机；后者的参数类型没有 `ExactTiming`，cron 函数体也没有 jitter 调用。不能将两者拼成一条调用链。
- **[静态实证]** jitter 是 `FNV-1a-64(seed) % windowNanoseconds`，不是每次触发重新随机。seed 为 `cascadeID`、工具调用的 `StepIndex()`、cron 表达式和 prompt 的带分隔符组合。普通固定时间任务的 window 为一分钟；满足特定检查的日内周期任务用周期长度；`@every` 无 jitter。
- **[静态实证]** CLI artifact 行评论在面板中是 `map[int]string`，按源码行排序后作为纯文本用户输入发送。当前检查到的这条提交路径没有版本号或内容 hash 参数。相同内容重载保留评论，内容变化会清空评论。
- **[静态实证]** artifact 的 CLI 审阅状态折叠按 URI 维护 `new` / `approved` / `rejected`；这与包含 `Version` 的 artifact metadata、结构化 `ArtifactComment` protobuf 是不同层次。不能因后两种类型存在，就声称 CLI 面板的评论提交绑定某个版本。
- **[未知运行路径]** 未运行 `antigravity`，包括 `--help`、`--version`；未登录、未使用账号或模型、未调用服务。因此没有证明某一实际会话选择哪种执行器、模型如何使用这些参数、退出或恢复后是否重新注册调度等运行结果。

全文使用三种证据标签：**文档事实**指固定官方版本的公开说明；**静态实证**指本次读取的函数体或类型数据；**未知运行路径**表示尚未通过授权运行或完整调用链确认。源文件名和行号来自二进制的调试行表，**不是公开源码链接**。

## 1. 发行物、来源与复核方法

### 1.1 固定输入

| 项目 | 值 |
| --- | --- |
| 官方发布 | <https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.23> |
| 官方包 | <https://github.com/google-antigravity/antigravity-cli/releases/download/1.5.23/agy_cli_mac_arm64.tar.gz> |
| 压缩包 SHA-256 | `98bd322ad95bb05f874082d401d6948ccc1cf653333b4c3e9e0235f4f51da407` |
| 包内二进制大小 | `234095040` bytes |
| 二进制 SHA-256 | `11b89f933b5657a42eb487f3ba20ede6520441989d89776a4a30a41ceb4b7744` |
| 格式 | Mach-O 64-bit executable arm64 |
| Go build information | `go1.28-20261102-RC01 cl/1012564305 +298f53e483 X:fieldtrack,boringcrypto,nogolistexportnewformat` |
| 对应公开仓库 commit | `184beb31c46ed7c8c5865f99cf6c80c28a5c6208` |

**[文档事实]** 固定 commit 的公开仓库提供 README、CHANGELOG、issue 模板及示例，没有 CLI 实现或开源许可证。发行包中只有二进制，没有 `.go`、source map 或附带的 LICENSE。这不表示没有使用条款，也不赋予 Google 二进制任何第三方项目的许可证。

### 1.2 如何取得函数体，而不执行发行物

宿主的 `go tool nm` 只能读出外部导入符号，`go tool objdump -s CalculateCronJitter` 没有给出函数体，因此没有把空输出当作成功逆向。实际采用以下只读流程：

1. 通过 Mach-O load commands 找到 `__text` 和 `__lrodata_gopcln`。
2. 解析 Go `pclntab`，恢复 **200,612** 个函数的名称及地址范围。
3. 对目标地址使用宿主 `objdump -d --start-address=… --stop-address=…`，读取真实 ARM64 分支、调用、字段访问和常量。
4. 用 Go 标准库 `debug/macho` + `debug/gosym` 独立复核地址、结束地址和源文件行号，结果与自写读取器相符。
5. 解析 `__go_type` 的结构体字段及接口方法；例如 `ToolContext` 接口中 `0x28` 槽确为 `StepIndex`，`ScheduleTool` 的 `0x28` 字段确为 `cascadeID`。这使 seed 和字段含义不再只是按寄存器用途猜测。
6. 复核直接 `BL` 调用及注册表中的构造器引用。没有把“未发现直接调用”当作排除间接调用的证明。

主要定位参数：

```text
__text.addr              = 0x100001180
__text.fileoff           = 4480
__lrodata_gopcln.fileoff = 79346560
pclntab magic           = 0xfffffff1
nfunc                   = 200612
funcnametab offset      = 0x48       (相对 pclntab)
functab/pcln offset     = 0x233acb0  (相对 pclntab)
__go_type.fileoff       = 167601872
```

ARM64 `BL` 的目标用恢复出的函数表解析；只在指令和长度能对应时读取 Go 字符串。Go 字符串不是 NUL 结尾，相邻字符串并不能合并成一条错误消息。

### 1.3 关键函数索引

所有地址为这个固定二进制的未重定位虚拟地址；不同构建或实际进程的 ASLR 地址不可直接套用。

| 函数（省略共同包前缀） | 地址范围 | 行表中的文件及起始行 |
| --- | --- | --- |
| `cron.Parser.Parse` | `0x100bb15b0–0x100bb1bb0` | `third_party/golang/cron/parser.go:87` |
| `cron.getField` | `0x100bb2120–0x100bb21f0` | 同文件 `:235` |
| `cron.getRange` | `0x100bb21f0–0x100bb2810` | 同文件 `:253` |
| `cron.dayMatches` | `0x100bb3e60–0x100bb3f90` | `third_party/golang/cron/spec.go:179` |
| `shared.CalculateCronJitter` | `0x100e61ca0–0x100e61d90` | `cortex/shared/schedule_args.go:37` |
| `shared.cronJitterWindow` | `0x100e61d90–0x100e61f90` | 同文件 `:56` |
| `(*shared.ScheduleArgs).Validate` | `0x100e61f90–0x100e62370` | 同文件 `:118` |
| `(*tools.scheduleArgs).validate` | `0x1023d8e40–0x1023d9370` | `oneharness/internal/tools/schedule.go:49` |
| `(*ScheduleTool).Execute` | `0x1023d9540–0x1023d9780` | 同文件 `:143` |
| `(*ScheduleTool).Continue` | `0x1023d9780–0x1023d9af0` | 同文件 `:164` |
| `(*ScheduleTool).startTimer` | `0x1023d9af0–0x1023da4b0` | 同文件 `:185` |
| `(*ScheduleTool).continueTimer` | `0x1023da4b0–0x1023daa30` | 同文件 `:248` |
| `(*ScheduleTool).startCron` | `0x1023daa30–0x1023dae40` | 同文件 `:282` |
| `(*ScheduleTool).continueCron` | `0x1023dae40–0x1023db610` | 同文件 `:312` |
| `(*ScheduleTool).cronJitter` | `0x1023db610–0x1023db750` | 同文件 `:360` |
| `tools.cronDeadline` | `0x1023db750–0x1023db810` | 同文件 `:369` |
| `(*ScheduleSubHandler).Handle` | `0x10302c360–0x10302c610` | `cortex/handlers/schedule_subhandler.go:41` |
| `(*ScheduleSubHandler).handleOneShot` | `0x10302ca60–0x10302dde0` | 同文件 `:95` |
| `(*ScheduleSubHandler).handleCron` | `0x10302dde0–0x10302e9b0` | 同文件 `:261` |
| `artifactreview.parseDecision` | `0x1031f1c10–0x1031f1d80` | `cli/artifactreview/format.go:69` |
| `(*artifactreview.State).Fold` | `0x1031f1e20–0x1031f2200` | `cli/artifactreview/state.go:73` |
| `(*artifactreview.State).fold` | `0x1031f2200–0x1031f2920` | 同文件 `:154` |
| `artifactreview.IsReviewPending` | `0x1031f34a0–0x1031f3610` | `cli/artifactreview/step_inspect.go:248` |
| `(*artifactCommand).Execute` | `0x1035313b0–0x1035313c0` | `cli/commands/artifact.go:16` |
| `ArtifactDetailModel.LoadFile` | `0x1035a30d0–0x1035a3c50` | `cli/model/artifact_detail.go:792` |
| `ArtifactDetailModel.formatComments` | `0x1035af280–0x1035af690` | 同文件 `:2490` |
| `artifacts.updateArtifactMetadata` | `0x1010002a0–0x101000720` | `cortex/artifacts/utils.go:630` |

## 2. schedule：两条实际注册路径

### 2.1 注册与分派

**[静态实证]** `oneharness/internal/tools/tools.init` 将名字 `schedule` 注册到 `NewScheduleTool`，既有空版本键，也有 `2026.10` 版本键。注册用的函数值 `0x10b5fda88` 指向构造器 `0x1023d9370`。该工具的局部调用链为：

```text
ScheduleTool.Execute
  → JSON Unmarshal 到 tools.scheduleArgs
  → scheduleArgs.validate，cron 时返回已解析的 schedule
  → 有 cron schedule：startCron
  → 否则：startTimer
  → core.Await 返回可继续的等待结果

ScheduleTool.Continue
  → 重新解析参数
  → wakeup 为 background_unavailable：返回环境不支持后台任务的错误
  → CronExpression 非空：解码 scheduleState，continueCron
  → 否则：continueTimer
```

**[静态实证]** `cortex/sharedfragment.map.init.1` 另将 `schedule` 映射到 `NewScheduleSubHandler`，构造器函数值为 `0x10b5f6608`。它经 `shared.ScheduleArgs.FromArgsMap` 读取 generic step 参数，按 `CronExpression` 是否非空分派到 `handleCron` / `handleOneShot`。该路径还配有 `ScheduleToolConverter`。

这些注册和局部分支均可从指令和函数值复核。但**静态注册不等于已证明本机实际会话选择哪一个执行器**。另有 `multicall.calculateJitter` 调用共享 jitter 函数，用于另一调度入口；不能将它误写成旧 `ScheduleSubHandler` 的内部调用。

### 2.2 参数类型与验证差异

**[静态实证]** 类型元数据给出以下布局，数值字段都是 `int64`：

| 字段 | `tools.scheduleArgs` | `shared.ScheduleArgs` |
| --- | --- | --- |
| `DurationSeconds` | `0x00` | `0x00` |
| `CronExpression` | `0x08` | `0x08` |
| `MaxIterations` | `0x18` | `0x18` |
| `TimerCondition` | `0x20` | `0x20` |
| `Prompt` | `0x30` | `0x30` |
| `IsDaemon` | `0x40` | `0x40`，带 `jsonschema:"-"` |
| `ExactTiming` | `0x41` | **不存在** |

新路径的独立验证伪代码：

```text
reject if DurationSeconds < 0
reject if MaxIterations < 0
reject if DurationSeconds == 0 and CronExpression is empty
reject if DurationSeconds != 0 and CronExpression is nonempty

if DurationSeconds != 0:
    reject if MaxIterations != 0
    reject if IsDaemon
    reject if ExactTiming
    return timer mode

schedule = parse standard cron(CronExpression); reject on parse error
reject if TimerCondition is nonempty
return schedule
```

注意：

- **零与负数不同**。`DurationSeconds=0` 相当于未提供 timer；没有 cron 就报二选一错误。`MaxIterations=0` 是无限，不是触发零次；负数拒绝。错误文本虽写 “positive integer”，不能据此把零的两种语义混为一谈。
- `Prompt` 在 schema 中是 required，但上述验证函数**没有非空检查**，后续函数为字符串为空的情况准备了默认通知。因此“schema required”和“函数拒绝空 prompt”不是同一事实。
- `TimerCondition` 的 sender 身份和重复条件检查在 `startTimer` 的辅助函数中，不在 `validate` 中。
- 旧 `shared.ScheduleArgs.Validate` 会把 timer 的空 `TimerCondition` 改成 `never`，并拒绝 timer 与非零 `MaxIterations` 的组合；它没有新路径中的 timer + `IsDaemon` / `ExactTiming` 检查。新路径没有此默认值写入，但执行时把空值与 `never` 等同处理。
- **[文档事实]** [CHANGELOG L1255](https://github.com/google-antigravity/antigravity-cli/blob/184beb31c46ed7c8c5865f99cf6c80c28a5c6208/CHANGELOG.md#L1255) 说明整数可以由模型以 bare JSON number 输出，非整数会拒绝。本次没有运行 JSON 边界输入矩阵，不把文档的类型兼容性当成本次动态测试结果。

### 2.3 稳定 cron jitter 的完整算法

**[文档事实]** [1.4.5 条目，L562](https://github.com/google-antigravity/antigravity-cli/blob/184beb31c46ed7c8c5865f99cf6c80c28a5c6208/CHANGELOG.md#L562) 描述 consistent per-schedule offset、日内周期偏移、固定时刻仍落在计划分钟内、可请求 exact timing，以及 `@every` 不变。

**[静态实证]** 新路径的实际算法可独立表述为：

```text
cronJitter(args, toolContext, parsedSchedule):
    if args.ExactTiming:
        return 0
    seed = format("%s_%d_%s_%s",
                  cascadeID, toolContext.StepIndex(),
                  args.CronExpression, args.Prompt)
    return CalculateCronJitter(parsedSchedule, seed)

CalculateCronJitter(schedule, seed):
    if schedule is nil or schedule is ConstantDelaySchedule:
        return 0
    window = cronJitterWindow(schedule)
    if window <= 0:
        return 0
    hash = 0xcbf29ce484222325
    for each byte in seed:
        hash = ((hash XOR byte) * 0x100000001b3) modulo 2^64
    return unsigned(hash) modulo window_in_nanoseconds
```

`StepIndex()` 来自接口方法表，不是任务随机 ID；种子不含当前时间。重复触发会重新计算同一输入的同一偏移。不同 Pi 实现若使用自己的 session/task identity，应声明是本包身份模型，不能声称与官方 seed 字节等价。

window 检查不是简单统计 cron 表达式中的 `*` 数量：

```text
cronJitterWindow(schedule):
    location = UTC
    eligibleForPeriod = true
    if schedule is SpecSchedule:
        if schedule.Location is neither nil nor time.Local:
            location = schedule.Location
        eligibleForPeriod = star-bit(Dom)
                            and star-bit(Month)
                            and star-bit(Dow)

    epoch = 1970-01-01 00:00:00 in location
    first = schedule.Next(epoch - 1 second)
    if first is zero time:
        return 0
    if eligibleForPeriod and first == epoch:
        second = schedule.Next(epoch)
        third = schedule.Next(second)
        interval = second - epoch
        if interval > 0 and third - second == interval and interval < 24 hours:
            return interval
    return 1 minute
```

`SpecSchedule` 的 `Dom` / `Month` / `Dow` 字段高位标记来自解析器的 star bit。默认参考时区是 UTC；显式 cron 时区可以改变参考时区。**这只用于识别 jitter window，不把真正 cron 的触发时区改成 UTC。**

可由此推导的例子（算法推导，不是运行官方 CLI）：

| cron | window / 结果 |
| --- | --- |
| `*/30 * * * *` | 30 分钟；偏移落在 `[0, 30min)` |
| `0 * * * *` | 1 小时 |
| `0 */2 * * *` | 2 小时 |
| `0 9 * * *` | 1 分钟；仍在 09:00 的计划分钟内 |
| `15 * * * *` | 1 分钟；参考午夜不命中，不能仅凭“每小时”就给 1 小时 window |
| `0 0 * * *` | 1 分钟；24 小时被严格上界排除 |
| `@every 30m` | 0 jitter，走 ConstantDelaySchedule 提前返回 |
| 任意 cron + `ExactTiming=true` | 0 jitter |

只比较参考点后的两个间隔，不代表程序验证了未来整年每个间隔都相同；例如不整除小时长度的分钟步长不能被额外解释为数学上全局等距。

#### Cron 字段边界与 star bit

**[静态实证]** 本版本 vendored cron 的 weekday 数字范围是 **`0..6`，不接受 `7` 作为 Sunday**。证据不只是通用 cron 库的惯例：

- 静态全局 `0x10dcc7210` 的 bounds 两个 64-bit 数依次为 `min=0`、`max=6`。
- `Parser.Parse` 在 `0x100bb1a04` 读取该 bounds，作为最后一个 weekday 字段的参数调用 `getField`（`0x100bb1a38`）。
- `cron.init` 的 weekday 名称表只写入 `sun` / `mon` / `tue` / `wed` / `thu` / `fri` / `sat`，对应 `0..6`；没有另设字符串 `"7"` 的名称别名。
- `parseIntOrName` 的数字分支调用 `mustParseInt` → `strconv.Atoi`，没有将 `7` 归一化为 `0`。
- `getRange` 在 `0x100bb236c` 比较 range end 与 max，超出时走 `end of range (%d) above maximum (%d): %s` 错误分支。因此独立数字 `7`、范围 `0-7` 和含 `7` 的列表都会拒绝。

`starBit` 是 `uint64(1) << 63`，不是“枚举值覆盖全字段”的推导结果，也不是 `field.includes("*")`：

```text
parse each comma-separated part:
    parse its range and optional /step
    starBit = set if range's first item is exactly "*" or "?", otherwise clear
    if an explicit step is greater than 1: clear starBit
    reject invalid bounds or nonpositive step
    return selected-value bits OR starBit
field mask = bitwise OR of all comma-part masks
```

具体指令证据为：`getRange` 在 `0x100bb229c` 的 wildcard 分支设置 bit 63，在 `0x100bb2348` / `0x100bb2350` 按 step 是否大于 1 选择保留或清除；`getField` 的分隔回调只匹配逗号，`0x100bb2168` 将每段返回 mask 做 OR。

| 合法字段写法 | star bit | 含义 |
| --- | --- | --- |
| `*`、`?` | 保留 | 覆盖全部合法值，且标为 wildcard |
| `*/1` | 保留 | step 为 1 不清标记 |
| `*/2` | **清除** | 即使包含字面 `*`，也不再带标记 |
| `*,1` | 保留 | 各段 OR，`*` 段的标记仍在 |
| `*/2,1` | 清除 | 两段都没有标记 |
| 显式全范围，如 DOM 的 `1-31`、DOW 的 `0-6` | 清除 | 不因覆盖全部值而重新设置标记 |

`dayMatches` 也直接使用该标记：在 `0x100bb3f44` 之后检查 DOM / DOW 的 bit 63，**任一带标记则采用 AND，两者都不带标记则采用 OR**：

```text
domMatches = selected DOM bit contains the date's day-of-month
dowMatches = selected DOW bit contains the date's weekday
if Dom has starBit or Dow has starBit:
    return domMatches AND dowMatches
return domMatches OR dowMatches
```

例如 DOM=`*/1` 或 `*,1`、DOW=`1` 时只命中周一；DOM=`*/2`、DOW=`1` 时则命中奇数日 **或** 周一。将 DOM 的 `1-31` 自动改写成 `*`，也可能改变与受限 DOW 的组合结果。这里的 weekday 计算与范围均以 Sunday=`0` 为起点。

jitter 资格检查比 day matching 更严格：它要求 **DOM、Month、DOW 三个字段都带 star bit**，然后还要通过参考午夜与间隔检查。因此这三个字段中的 `*/1` / `*,1` 可以通过 star-bit 这一关，`*/2` 或显式全范围不能；分钟和小时字段不参与此 star-bit 资格判断。以上均为 parser / matcher 函数体及静态数据的结论，未运行官方程序。采用接受 weekday `7` 的其他 cron 库时，应显式拒绝该非同义输入；字段规范化和 DOM/DOW 组合语义也须单独校验，不能只比较可接受语法。

### 2.4 cron 的时间状态与迭代

**[静态实证]** `tools.scheduleState` 只有 `Iterations int64` 和 `NextSlot time.Time`。`NextSlot` 是未加 jitter 的逻辑时刻，不是已经延后的 deadline。

```text
startCron:
    record active/in-progress render result
    jitter = cronJitter(...)
    now = time.Now()
    state = { Iterations: 0, NextSlot: schedule.Next(now - jitter) }
    await deadline cronDeadline(now, state.NextSlot, jitter)
    attach background title/description and completion-notification options
    if IsDaemon: attach WithIsDaemon option

cronDeadline(now, logicalSlot, jitter):
    deadline = logicalSlot + jitter
    if deadline > now: return deadline
    return now + 1 second

continueCron(state, wakeup):
    if wakeup is cancelled:
        return cancelled result with current iteration count
    reject any event other than deadline
    parse CronExpression again
    state.Iterations += 1
    send high-priority trigger notification using Prompt,
        or default "Cron schedule triggered (iteration N)."

    if MaxIterations > 0 and state.Iterations >= MaxIterations:
        send completion notification naming the reached maximum
        return completed result

    jitter = cronJitter(...)
    now = time.Now()
    base = max(now - jitter, state.NextSlot)
    preserve base's relevant time-location semantics
    state.NextSlot = schedule.Next(base)
    await cronDeadline(now, state.NextSlot, jitter)
```

由此不能实现成单纯 `Next(now) + jitter`，也不能每次从上次实际唤醒时间开始 `sleep(period)`。迟到时比较 `now-jitter` 与旧逻辑 slot，再选择后续 slot；没有逐条补发全部错过的 cron 时刻。

达到上限时的额外完成文本为 `Cron schedule completed after reaching its maximum of %d iterations.`；取消分支只返回 cancelled 结果，不发送下一次 `Prompt`。

### 2.5 `@every` 的底层语义

**[静态实证]** `cron.parseDescriptor` 的 `@every ` 分支使用 `time.ParseDuration`，随后把 duration 提升到至少一秒，并向下截成整秒。`ConstantDelaySchedule.Next(t)` 的实际公式是：

```text
delay = floor(max(parsedDuration, 1 second) / 1 second) * 1 second
next = t + delay - t.Nanosecond()
```

因此 `@every 1500ms` 的底层 delay 是一秒；`500ms`、`0s` 或负的可解析 duration 也被提升到一秒。它们与 `DurationSeconds` 的负数拒绝规则不是同一验证路径。`Next` 返回整秒对齐时刻；cron 的后续基准仍由上一节的状态机决定。不要把 `@every` 的“无 jitter”解读成“毫秒精度相对等待”。

### 2.6 timer、消息取消与生命周期

**[静态实证]** 新路径在 `startTimer` 执行以下检查，之后建立 deadline 等待：

1. 指定的 task 已经结束时，可以立即返回 `cancelled_early`，不等待剩余秒数。
2. `checkTimerCondition` 接受空值、`never`、`any`；其他字符串必须能对应 running task 或直接 subagent 身份，否则报错。
3. `checkOverlappingTimers` 检查已在运行的 `schedule` task：空 / `never` 不冲突；两个非空可取消条件，只要任一是 `any` 或 sender 相同，就拒绝新 timer，避免重复消费同一唤醒条件。
4. 非 `never` 条件还检查预先已有的未投递消息；条件已满足时立即返回 `cancelled_early`。相关 message-hub 查询含投递状态过滤，不能将它泛化成“历史上发过任意消息就取消”。
5. 空 / `never` 只等待 `now + DurationSeconds`。`any` 添加不限定 sender 的 message wait；其他有效 ID 添加限定 sender 的 wait。

`continueTimer` 按事件分流：

| 事件 | 行为 |
| --- | --- |
| `message` | `cancelled_early`，结果说明实际 condition 和 sender；不再发一条 timer-cancel 通知 |
| `deadline` | 发送 `Prompt`；空值时使用带 duration 和 task 标识的默认过期通知；完成 timer |
| `cancelled` | 返回取消结果，不触发过期 prompt |
| 其他 | 报 unexpected wakeup event 错误 |

**[文档事实]** [L1210](https://github.com/google-antigravity/antigravity-cli/blob/184beb31c46ed7c8c5865f99cf6c80c28a5c6208/CHANGELOG.md#L1210) 说明取消 timer 时去掉冗余的 `Timer Cancelled` 通知，结果会注明命中的 sender；与上述函数体一致。

**[静态实证]** `IsDaemon` 在 `startCron` 变成 `core.WithIsDaemon`，其闭包把 `BackgroundOpts.IsDaemon` 置真；`CortexBackgrounder.resolveBackgroundOpts` 再向外传递该值。它是后台任务分类，不是这里启动了 OS daemon。`startTimer` 不添加该选项。

**[静态实证]** 显式关闭执行器的一个完整分支已经确认：`AgentExecutor.Close` 的 `0x1025f3130` 调用 `Scheduler.CancelAll`；后者 `0x10166f1a0–0x10166f210` 对所有 parked step 调用 `cancel`，没有 daemon 过滤，随后关闭路径调用 `AdvanceCanceled`。因此这条关闭分支并不会因为 `IsDaemon` 而保留 scheduler 中的 cron。

**[未知运行路径]** 本次没有完整追出所有外层“任务完成”以及 CLI 关闭到执行器关闭的路由，不能仅凭 option 的传递保证其他结束路径一定保留或取消 cron。参数说明中的“当前 task 完成后仍触发”是官方意图；它不构成“关闭 CLI 后 timer/cron 仍存活”的证据。程序内 `Await` 状态可序列化，也不自动证明重启恢复、持久调度或后台服务能力。

### 2.7 旧 ScheduleSubHandler 不等于新状态机

**[静态实证]** 旧 `handleCron` 重新解析 cron，直接计算 `schedule.Next(time.Now())`，以 `time.Until` / `time.NewTimer` 等待并在函数内部循环发送通知、计数和更新 render info。`handleOneShot` 使用 timer、消息监听与 context 取消的等待结构，而非 `ScheduleTool.Continue`。

旧 `handleCron` 函数体没有对 `CalculateCronJitter` 或 `cronJitterWindow` 的调用，也没有 `ExactTiming` 字段。共享 jitter 函数在本发行物内的直接调用者为新的 `ScheduleTool.cronJitter` 和独立的 `multicall.calculateJitter`。这些事实说明两份实现不能互补成“唯一原版源码”。默认会话实际选哪条路径仍在未知运行路径范围内。

## 3. artifact：面板、评论、审阅状态和 metadata

### 3.1 `/artifact` 只打开面板

**[静态实证]** `artifactCommand.Execute` 的函数体只有返回一个函数值；该闭包返回 `messages.ChangeInputModelMsg{Model: 8}`。类型元数据确认消息的字段是 `Model`、`CommandName`、`ShortcutsTab`、`ConversationOnly`。这条入口不直接发送评论、不审批文件，也不写 metadata。

### 3.2 评论的行模型与提交文本

**[静态实证]** `ArtifactDetailModel` 中相关字段为：

```text
FilePath       string
FileName       string
RawContent     string
RenderedLines  []string
LineMapping    []int
Comments       map[int]string
commentGen     int
```

`Comments` 的 key 是零起点源码行索引，展示时经 `LineMapping` 与渲染行衔接；不是每个视觉换行都获得独立评论行号。一个 key 对应一个字符串，不是线程、作者、时间戳、resolved 状态或任意多条评论的数组。

`formatComments` 独立伪代码：

```text
if Comments is empty: return ""
keys = numeric sort ascending of Comments.keys
output = "[" + FileName + "]\n"
for lineIndex in keys:
    output += "L" + (lineIndex + 1) + ": " + Comments[lineIndex] + "\n"
return output
```

例：文件 `plan.md` 的内部 key `0` 和 `9` 对应：

```text
[plan.md]
L1: Clarify the goal.
L10: Keep this alternative.
```

`dismiss` 先格式化，再清空面板评论；闭包在评论文本非空时把文本交给 `Manager.handleUserInput`，另增加可见的 `/artifact` command output，随后回到原面板或 artifact 列表。**[静态实证]** 这条闭包调用没有传递 artifact version、hash 或结构化 `ArtifactComment` 对象。

这只是检查到的终端 detail 面板路径。不能拿它取代 Remote Control、IDE 或其他 protobuf 调用者的评论协议。

### 3.3 LoadFile 与内容变化

**[静态实证]** `LoadFile` 先比较旧 `FilePath` 与新 path：

- 不同文件：重新创建评论 map，并重置评论 generation、selection、渲染和滚动等状态。
- 同一文件：不因调用 `LoadFile` 本身而清空评论。
- 读取闭包调用 `LocalPathToURI` → `Manager.ReadConversationFile`，返回 `{path, content, err}` 消息。没有在这个读取消息中附带 metadata version。
- 异步返回时再次比较消息 path 与当前 path，过时的其他文件结果不会覆盖当前文件。
- `updateInner` 的 content-loaded 分支在旧 `RawContent` 非空且新内容不相等时，清空 `Comments` 并增加 `commentGen`；内容完全相同则保留评论，再更新 `RawContent`。

比较是内容字符串相等，不是对 metadata `Version` 的比较。本次没有证明所有编辑器完成路径都采用内容 hash；从已读的分支也不应推导 hash 协议。

**[文档事实]** [L1423](https://github.com/google-antigravity/antigravity-cli/blob/184beb31c46ed7c8c5865f99cf6c80c28a5c6208/CHANGELOG.md#L1423) 说明 `Ctrl+G` 打开 `$EDITOR`、未提交评论有确认、文件内容没变则保留评论。静态 `openEditor` 调用 `editing.OpenEditorAtLine`，传入映射后的源码行号加一；这与文档相符，但没有实际打开编辑器测试。

### 3.4 审阅文本解析与状态折叠

**[静态实证]** `artifactreview.State` 的全部字段为：

```text
statuses   map[string]Status   # URI → 状态字符串
uriByName  map[string]string   # 可解析名字 → 唯一 URI；歧义名映射为空
checkpoint int
entry      map[string]Status   # 本轮折叠的原始状态，用于生成变化集
```

`parseDecision` 的前缀表在数据段中只有以下两项，尾部的空格是前缀的一部分：

| 精确前缀 | 状态 |
| --- | --- |
| `[Approved] ` | `approved` |
| `[Rejected] ` | `rejected` |

独立解析规格：

```text
line = TrimSpace(line)
find a case-sensitive prefix from the two-row table
if none: no decision
name = TrimSpace(removePrefix(line))
name = Trim(name, backtick character)
name = TrimSpace(name)
if name is empty: no decision
return name, status
```

因此普通 `[filename]` 评论头不会被这段 parser 当作 approve/reject；`[approved]` 的大小写也不匹配。`Trim` 去掉两端连续反引号，不是解析任意 Markdown。

内层 `State.fold` 的实际分支可概括为：

1. **完成的 artifact edit**：接受 CodeAction 或 generic file-edit 两种 step 表示；generic 路径进一步用 `steps.FinishedFileEdit` 和 artifact 目录 matcher，CodeAction 路径检查 `IsArtifactFile`。获取 URI 后注册文件名、URI 等别名。相同别名若指向多个 URI，记为歧义，不随意选择其中一个。该 URI 的状态转为 `new`，并记住旧状态用于变化集。
2. **UserInput**：按换行逐行调用 `parseDecision`，只处理能经 `uriByName` 唯一解析到 URI 的决定。更新 `approved` 或 `rejected`；未知名和歧义名跳过。这是按 URI 的文本协议，不是版本签名或内容比较。
3. **其他 step**：不改这些审阅状态。

外层 `Fold` 从 checkpoint 起处理 suffix，并只越过稳定的 step 前缀推进 checkpoint；可变/未完成位置会留待后续重折。若输入 step 列表比 checkpoint 短，则重置并从头重建，同时保留重置前状态供变化集比较。返回值是本次实际变化的 URI→状态，不是把所有早期文件自动批准。

**[文档事实]** [L1166](https://github.com/google-antigravity/antigravity-cli/blob/184beb31c46ed7c8c5865f99cf6c80c28a5c6208/CHANGELOG.md#L1166) 说明重新打开列表不应把较早、未审阅、评论过或拒绝的 artifact 全标成 approved。上述增量折叠和真实状态保留与该修正方向一致；文档中的 “commented on” 不能单独证明此 `State` parser 有 `commented` 决策前缀。

`ArtifactViewModel.reviewSummaryText` 使用同一前缀表，把当前草稿决定写成 `[Approved] <name>` / `[Rejected] <name>` 的多行文本；`submitAndExit` 的闭包再通过 `Manager.handleUserInput` 提交。不要把 UI 中尚未提交的草稿选择当作已经进入历史记录的审阅。

### 3.5 IsReviewPending 不是所有文件的最终审阅状态

**[静态实证]** `IsReviewPending` 从 trajectory 的末尾往回扫描：

```text
for step in reverse(steps):
    if step is nil: continue
    if step is UserInput: break
    uri = artifactEditURI(step)
    if uri is nonempty and artifactMatcher.matches(uri):
        return true
return false
```

因此它问的是“最近一条用户输入之后是否有可识别的 artifact edit”，不是遍历整个 `statuses` map 找任何未批准文件，也不比较 artifact metadata version。`ArtifactViewModel.isReviewMode` 还先检查会话状态中的一个关闭条件再调用它；`Manager.publishSnapshot` 也使用它。具体 UI 状态与 `State.statuses` 应分别描述。

### 3.6 文件目录、metadata 与版本边界

**[静态实证]** `GetArtifactBaseDirectoryPath` 从文件系统接口取得应用数据目录再拼 `brain`；`GetArtifactDirectoryPath` 再拼 conversation/cascade ID。`getArtifactMetadataPath` 用同目录下的 `<fileName>.metadata.json`。

**[静态实证]** `codeium_common.ArtifactMetadata` 确有以下字段：`ArtifactType`、`Summary`、`CreatedAt`、`UpdatedAt`、`Version int64`、`RequestFeedback bool`、`UserFacing bool`。`updateArtifactMetadata` 读取旧 sidecar、以 protojson 解码、合并传入 metadata，再以 protojson 写回；它本身**没有递增 Version 的算术**。当传入 metadata 为 nil 时直接返回。只读这一函数不足以恢复所有版本生成、快照或回滚规则。

此外，二进制中还确实有两种不同结构：

- `ArtifactReviewState`：`ArtifactUri`、`Status`、`LastReviewedTime`、`LastReviewedContent`。
- `ArtifactComment`：`ArtifactUri`、scope oneof、`Comment`、`ApprovalStatus`、`PageTitle`。

它们的字段存在是类型实证，不是终端评论面板使用它们的调用链实证。尤其不能把 `ArtifactMetadata.Version`、`ArtifactReviewState.LastReviewedContent` 和面板的行评论拼成一个“官方 hash/版本绑定审阅协议”。

**[未知运行路径]** 本次没有完整恢复 version 的生成和变化规则、所有 snapshot/revert 的磁盘格式，也没有证明普通文件的每次变动都生成 metadata。旧版第三方文档观察到 `~/.gemini/antigravity-cli/brain/<id>/`，只能作旧版线索；不能据此固定本版本的可配置应用目录或所有 metadata 规则。

## 4. 对独立 Pi 实现的边界要求

这些是研究结果的应用边界，不是 Google 的 Pi 集成合同：

- 可以独立实现 timer / cron、稳定 jitter、条件取消、任务列表和 artifact 审阅交互；无需、也不应复制机器代码或恢复出的实现源码。
- Pi 的 session、branch、tool call、后台任务和消息 sender 不等同于 Antigravity 的 cascade/trajectory/StepIndex。身份、存储、turn-end、取消和通知队列要按 Pi 的公开能力定义，显式记录差异。
- 若 Pi 无直接 subagent sender 身份，不应把任意用户文本伪装成官方 sender-ID 协议。若没有跨进程 scheduler，不应因 `IsDaemon` 名称承诺进程退出后继续运行。
- artifact 的内容 hash、审阅快照、作者、线程或多评论等可以是原创产品选择，但必须说明属于本包协议，不能称作从当前 CLI 面板恢复的原样行为。
- 官方 release 中的旧/新调度路径并存；兼容目标应说明参照哪一条。`ExactTiming` 的参数说明不能被推广到不存在该字段的路径。

## 5. 验证记录与未执行项

已执行的检查全部离线、只读发行物；自写解析器与标准库探针的输出只留在临时研究目录，没有将官方二进制或反汇编加入仓库：

- 复核二进制 SHA-256；与本文固定输入一致。
- 自写 Mach-O / pclntab 读取器恢复函数边界；Go 标准库 `debug/gosym` 独立恢复同样的 `200612` 个函数，并交叉验证目标地址和行表。
- 对目标函数进行宿主 ARM64 反汇编，检查条件分支、64-bit FNV 常量、unsigned modulo、时间纳秒常量、typed field offsets 以及调用目标。
- 读取 Go runtime 类型与接口表，核对参数类型差异、`StepIndex` 槽、`cascadeID`、`scheduleState`、评论 map、审阅状态及 protobuf 字段。
- 执行文末的只读复核脚本，校验文中 28 处函数范围与恢复出的函数表相符；从指令重读 FNV/minute/day 常量，验证 FNV 标准向量（`hello → a430d84680aabd0b`）和评论格式字面量，检查文档无行尾空白。补核 weekday bounds 静态值、step 对 star bit 的分支、逗号列表 OR 以及 DOM/DOW 的 AND/OR 分流。这些是读取器与独立规格的检查，不是运行官方调度器。

未执行：官方程序（包括 help/version）、账号/模型/网络服务调用、真实 TUI、第三方测试套件、registry 访问、工具安装、用户配置修改、重启/退出恢复验收。对实际触发时间、时区/DST、消息并发顺序、UI 键盘流程和存储恢复的运行结论一律保留为未验收；静态规格不替代这些验收。

### 离线最小复核

以下命令仅适用于本文哈希对应的**已有文件**；`BINARY` 指向该文件，不进行下载或安装，也绝不直接执行它：

```sh
shasum -a 256 "$BINARY"
otool -l "$BINARY"
node - "$BINARY" <<'NODE'
const fs = require('node:fs');
const bytes = fs.readFileSync(process.argv[2]);
const section = 79346560;
const word = offset => Number(bytes.readBigUInt64LE(section + offset));
if (bytes.readUInt32LE(section) !== 0xfffffff1) throw new Error('wrong pclntab');
const count = word(8);
const names = section + word(32);
const table = section + word(64);
const textBase = 0x100001180;
const wanted = /CalculateCronJitter|cronJitterWindow|ScheduleArgs.*Validate|ScheduleTool.*(startTimer|startCron|Continue)|artifactreview.*(Fold|parseDecision|IsReviewPending)|ArtifactDetailModel.*(LoadFile|formatComments)/;
for (let index = 0; index < count; index++) {
  const slot = table + index * 8;
  const entry = textBase + bytes.readUInt32LE(slot);
  const end = textBase + bytes.readUInt32LE(slot + 8);
  const fn = table + bytes.readUInt32LE(slot + 4);
  const nameStart = names + bytes.readInt32LE(fn + 4);
  const name = bytes.toString('utf8', nameStart, bytes.indexOf(0, nameStart));
  if (wanted.test(name)) console.log(entry.toString(16), end.toString(16), name);
}
console.log('functions:', count);
NODE
objdump -d --no-show-raw-insn \
  --start-address=0x100e61ca0 --stop-address=0x100e61f90 "$BINARY"
```

最后一条命令反汇编 jitter 和 window 两个函数，仍然不运行目标程序。其他函数可按索引表替换地址。函数名和行号的第二条独立校验路径是 Go 标准库 `gosym.NewTable(nil, gosym.NewLineTable(pclntabBytes, textSectionAddr))`；使用本地 toolchain 并禁用 module/registry 访问即可，不需要反编译器或第三方依赖。
