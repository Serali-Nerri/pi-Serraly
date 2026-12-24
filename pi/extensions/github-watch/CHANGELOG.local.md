# Local changes

Independent fork of `@howaboua/pi-github-watch@0.0.15`; see [UPSTREAM.md](../../../UPSTREAM.md).

- Keep the local watch state machine and GitHub gateway shared with Roam so both hosts classify failures, redact diagnostics and preserve unsent events consistently. Distinguish a missing CLI, authentication and access failures from recoverable network and response errors. Use bounded jitter and GitHub retry headers rather than fixed retries.
- Reject partial GitHub results and use ETags to avoid downloading unchanged Actions runs. A delivery failure retries the original event before any new poll. A paused watch resumes from the confirmed baseline after one minute.
- Keep watches in memory for the current Pi session, defer updates and pause notices while Pi cannot accept prompts during compaction or tree navigation, and report watch counts in the footer.
- Use the local Codex Conversion public exports for optional Code Mode registration and developer messages. Keep the tool available eagerly with compact usage discovery rather than standing PR guidance.
