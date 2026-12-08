# Local changes

This package is original; [UPSTREAM.md](UPSTREAM.md) records behavioral references rather than an upstream code baseline.

- Add offline fake-clock and seeded scheduler tests to guard delivery ordering, limits and session cleanup.
- Check formatting for JavaScript and other supported workspace file types as well as TypeScript and JSON.
- Use the workspace's formatter and Node type versions so local and root checks use the same tools.

## 0.1.0

- Add `/schedule` as a natural-language handoff to one `schedule` management tool, with `/tasks` terminal and text management, so deferred instructions do not block the conversation or require shell waits.
- Independently implement supported Antigravity 1.5.23 `oneharness` timer/cron behavior: zero sentinels, cancellation overlap checks, stable FNV jitter, exact-timing opt-out, logical slots, iteration caps/completion notices and whole-second `@every` intervals. Use Croner solely for calendar parsing and dates.
- Keep timers in memory and unreferenced; clear resources at session and branch boundaries, not at agent reply completion. Explicitly reject unsupported sender identities and `IsDaemon: true`, and disclose the default cron's explicit-cancellation requirement because public Pi has no equivalent task-completion model.
- Use native Pi schema validation with a provider-compatible root object, bounded prompt/list data, live TUI updates without polling and notification-failure cleanup. Ship neither tests nor Google implementation assets in the package.
- Remove the tool's `promptSnippet` and `promptGuidelines` so its existing description and schema are available without adding text to Pi's default system prompt.
- Align the host and schema dependencies to Pi 1.8.0 so Schedule uses the workspace's Pi baseline.
