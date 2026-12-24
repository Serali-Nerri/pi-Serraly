# Local changes

Active differences from `@howaboua/pi-roam-github-watch@0.1.0`; see [UPSTREAM.md](../../../UPSTREAM.md).

- Use the shared local gateway and state machine to keep the same conditional Actions reads, pagination checks, classified failures, redaction and retry budgets as the terminal extension.
- Persist one unconfirmed notification per watch in document v5. Submit it on a separate scheduler tick so a crash, timeout or pause cannot replace it with a later change. Retain the original request identity for Durable deduplication. The pane and status distinguish pending delivery from the confirmed result.
- Skip archived sessions and subagents. Recheck the original machine, Work grant, settings, account and repository before retrying delivery. Only the original conversation can accept the update; a quota-only receipt is display-only.
- Keep earlier watches visible and cancellable in the session pane after a settings override. Pause and resume still require the original settings. Match an exact URL in the calling conversation before parsing targets against the current host so a host change cannot block cancellation.
