# Local changes

Active differences from upstream `@howaboua/pi-github-watch@0.0.12`; see the [pinned baseline](../../UPSTREAM.md#源码基线).

- Retry temporary failures and rate limits without waking the agent. Pause immediately when `gh` is missing and give installation guidance instead of suggesting a permissions change. Distinguish authentication, access, response, and delivery problems. Redact home paths and credentials in diagnostics, including quoted paths with spaces and HTTP authorization headers.
- Retain updates when the delivery call reports a failure. Resume paused watches after one minute with their prior baseline so changes during a pause are not lost.
- Fetch PR state, the head commit, and the first page of each feedback connection in one GraphQL request. Reject partial responses with errors and fetch extra pages only when needed. Use conditional Actions requests to avoid downloading unchanged runs.
- Defer updates and pause notices during compaction and branch navigation until the session settles because Pi can reject prompts during those transitions. Refresh the UI context and show watch counts in the footer. Abort checks and clear the footer on session changes and shutdown.
- Use the workspace's public Codex Conversion exports for optional Code Mode registration and developer message types. Register `github_watch` eagerly in Code Mode (`discovery: "empty"`, without `deferLoading`). Nudge against polling `gh` in the tool description, and keep PR versus Actions run separation guidance in `USAGE` instead of standing `promptGuidelines`.
- Use `steer` for both the upstream developer message channel and Pi's native `sendUserMessage` fallback. A follow-up waits for the entire tool loop to finish and can disappear if the user interrupts the loop. Codex Conversion acknowledges acceptance, not model receipt.
