# @thelya/pi-schedule

Timers and recurring cron notifications in the current Pi conversation. The extension returns immediately, then delivers the instruction back to the agent when it is due. It does not start a process, poll a service, or keep Pi alive after exit.

Requires **Pi 1.11.0+** and **Node 24.0+**. Croner 11.0.1 supplies calendar parsing and next-date calculation; this extension owns the timers, state, jitter, delivery and cleanup.

## Load

```sh
pi install npm:@thelya/pi-schedule
```

For a local install, register `packages/pi-schedule` from the prepared installation workspace described in the repository's `docs/development.md` (本地安装工作区).

For workspace installation, see the repository's `docs/development.md` (本地安装工作区). Loading the extension starts no timers and needs no account or network access. It registers one tool, `schedule`, and two commands, `/schedule` and `/tasks`. Scheduled instructions use the session's normal agent and permissions.

Models receive the `schedule` tool's description and parameter schema. The tool adds no summary or rules to Pi's default system prompt.

In Codex Conversion's Code Mode and TS Notebook, `schedule` loads on demand. Run `text(await tools.schedule())` to display usage help. Passing `{}` returns the same help.

## Create a schedule

```text
/schedule in 10 minutes, check whether staging finished deploying and summarize errors
/schedule every five minutes, check progress, at most six times
/schedule every weekday at exactly 9am, remind me to review the release notes
```

`/schedule` sends your request to the agent, which interprets the timing and calls `schedule`. The command itself is not a natural-language date parser. A model is needed for that interpretation; the timer does not keep a model request or shell command waiting.

The tool accepts these actions:

| Action | Arguments | Effect |
| --- | --- | --- |
| Omitted / `help` | None | Show usage and capability limits. |
| `create` | `Prompt` and one timing mode below | Create a schedule. |
| `list` | Optional `TaskId` | Show summaries, or full details for one task. |
| `cancel` | `TaskId`, or `"all"` | Cancel active schedules; keep their entries. |
| `clear` | None | Remove finished, cancelled and failed entries; leave active schedules alone. |

Examples of tool arguments:

```json
{
  "action": "create",
  "DurationSeconds": 600,
  "Prompt": "Check whether staging finished deploying and summarize errors."
}
```

```json
{
  "action": "create",
  "CronExpression": "*/5 * * * *",
  "MaxIterations": 6,
  "Prompt": "Check progress and cancel this schedule if the work is complete."
}
```

### One-shot timers

- `DurationSeconds`: positive integer seconds. Zero is an unset value, so it requires a cron expression instead. Negative and fractional values are rejected.
- `Prompt`: required string; an empty string uses a default timer-expired notification.
- `TimerCondition`: `never` (the default, including an empty value), or `any` to cancel on the next user input or extension custom message. User inputs cancel on receipt, even when queued as a follow-up while Pi is busy. Custom messages cancel at their public `message_start` event. Assistant messages, tool results and this package's task-list output do not cancel it. Only one active `any` timer is allowed, avoiding overlapping consumers.

Cancellation does not send the timer's prompt or another cancellation wake-up. The incoming message retains its normal Pi behavior; a context-only custom message or input handled by another extension does not become a new agent turn merely because it cancelled a timer.

`MaxIterations`, `IsDaemon` and `ExactTiming` are cron-only: enabled/nonzero values are rejected for timers. Their unset values (`0`/`false`) are harmless.

### Cron

- `CronExpression`: five fields, for example `*/5 * * * *` or `0 9 * * MON-FRI`. Lists, ranges, steps, month/day names, and the usual calendar aliases (`@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly`, `@midnight`, `@annually`) are accepted. Weekdays are **0–6, Sunday=0**; numeric 7 is rejected. Six/seven-field expressions and Croner-specific `L`, `W`, `#` and `+` modifiers are not accepted.
- The default timezone is the Pi process's local timezone. Use a prefix such as `CRON_TZ=Europe/London 0 9 * * MON-FRI` or `TZ=UTC ...` to choose an IANA timezone. `TZ=Local` uses local time.
- `MaxIterations`: positive integer trigger cap. Omitted or zero means unlimited. Every delivered trigger carries its iteration number; reaching the cap sends an additional completion notification. Counts describe trigger dispatch attempts, not successful completion of the requested work.
- `ExactTiming`: defaults to false. Use true only when the user explicitly requires an exact wall-clock boundary. It disables the per-schedule jitter, not event-loop or operating-system delays.
- `@every` accepts a Go-style duration such as `@every 1h30m`. It has no jitter. Durations are truncated to whole seconds with a minimum of one second: `1500ms`, `500ms`, `0s` and `-1s` all produce a one-second interval. Use a positive duration appropriate for the work. Units are `ns`, `us`/`µs`/`μs`, `ms`, `s`, `m`, `h`.

**Jitter window.** Calendar cron normally spreads each trigger within its scheduled minute. When day-of-month, month and weekday are wildcards, check the first three slots from midnight on 1970-01-01. If the first slot is exactly at midnight and both gaps are equal, positive and under 24 hours, use that gap as the window. The window check uses the specified IANA timezone, or UTC for default/local schedules; actual slots still use the schedule's timezone. For example, `*/30 * * * *` uses 30 minutes; `0 9 * * *` and `15 * * * *` use one minute. Jitter is zero if the 1970-01-01 reference-epoch calculation finds no slot, or when using `ExactTiming: true` or `@every`. Creation rejects a schedule with no future slot.

**Stable offset.** Hash the UTF-8 seed `sessionId_taskId_expression_prompt` with FNV-1a-64, using the trimmed cron expression and the prompt as supplied. Take the unsigned hash modulo the window in nanoseconds, then truncate to milliseconds. The offset stays fixed for the lifetime of the schedule; Croner handles calendar dates and DST.

## Manage schedules

`/tasks` opens the terminal list. Use the configured selection keys (normally arrows) to move, **k** to cancel the selected task, **x** to clear finished entries, and **Enter** to close the list and show full task details in the transcript. Escape closes without showing details. The panel updates when task state changes; it has no refresh polling timer. The footer shows the number of active schedules.

Text commands also work in RPC and other modes:

```text
/tasks list
/tasks list 1
/tasks cancel 1
/tasks cancel all
/tasks clear
```

This list contains only this extension's timers and cron jobs, not shell processes or other extensions' background tasks. If another extension registers the same command, Pi assigns invocation suffixes normally.

Up to **100 entries** are kept, including finished entries. Clear finished entries to free space. `Prompt` is limited to 4,096 code points and `CronExpression` to 256. List text uses short expression/prompt previews; `schedule` with `action: "list", TaskId: "1"` returns full details. Clearing entries does not erase already stored Pi messages or tool results.

## Pi capability differences and lifetime

These limitations are intentional and surfaced in tool help/results:

| Requirement | Behavior in this package |
| --- | --- |
| Specific `TimerCondition` sender ID | Rejected. Public Pi events expose no equivalent subagent/background-task sender identity. Text resembling an ID is not treated as proof of identity. |
| Already queued, undelivered messages | No mailbox pre-check. `any` observes public `input` events on receipt and `message_start` events on delivery after creation. Pi has no public enqueue event for custom messages. |
| `IsDaemon: true` | Rejected. Public Pi events do not expose completion of the user's scheduled work. This option never starts an OS daemon. |
| Default / `IsDaemon: false` cron | **Not** automatically cancelled when an assistant reply ends. Cancel explicitly, use a finite `MaxIterations`, or close/change the session. Creation results repeat this difference. |
| Restart or reload recovery | None. Schedules are in-memory resources, not reconstructed from transcript history. |

Neither `agent_end` nor `agent_settled` is interpreted as completion of the user's scheduled work. In particular, a newly created timer survives the reply that announces it. Aborting an agent response also does not implicitly cancel an already accepted schedule.

Due notifications use public `pi.sendMessage` with `triggerTurn: true` and steering delivery: they start a turn while idle or arrive at Pi's next steering boundary while busy. They are not user-input text, slash commands or shell commands. Cancellation cannot retract a notification already handed to Pi. Missed cron slots are skipped rather than replayed in a burst, and there is no hard real-time guarantee.

All timers are unreferenced and cleared on session shutdown, reload, replacement, fork and branch-tree navigation. Compaction alone leaves them running. No timers survive process exit; print/JSON invocations will not remain alive merely to service a schedule. Transcript notices can remain visible after resuming a session, but the old schedules are not restarted.

## License

This implementation is MIT licensed; see [LICENSE](LICENSE).
