# Local changes

## 0.15.50

- Port pstack to a native, independently registered Pi skills package. Preserve explicit invocation, the playbooks, principles, and role briefs without adding a persistent mode or extension.
- Include Control UI, Control CLI, and Deslop so the existing verification and cleanup playbooks resolve their companion skills.
- Retain all 11 upstream guide pages verbatim for workflow concepts and restore the reference tables in the Pi README. Help and examples use start-of-message Pi skill invocation; delegates read sibling skill files directly. Leave out Cursor model setup, Grok Bot UI, and Benny.
- Prefer configured `poteto-agent` and `comment-sicko` profiles, falling back to writable profiles with the bundled briefs. Use independent subagents instead of forcing cross-vendor models; profiles supply model and reasoning settings.
- Use optional `notes` for checklists and native `$PI_SESSION_FILE` or saved JSONL for main-session mining, without relying on the Agent Comms `history` tool. The audit handles workspace buckets and flat `sessionDir` storage and filters candidates before parsing headers.
- Search `.agents/skills/` too when finding existing local skills, and `~/.agents/skills/` for personal mode skills. Keep Pi's default creation paths and check cross-directory links when copying a packaged skill.
- Restore upstream Bugbot support and the triage reference verbatim. Keep the Node launcher and pinned workspace dependency so `watch-pr` does not install dependencies at launch.
- Match unattended wakes to host capabilities. Document optional pi-schedule for timed or cron wakes and pi-github-watch for GitHub events instead of binding the playbook to one extension.
- Retain Statechart and the decision-log helper. Give terminal users actual screenshot and video paths, and present Mermaid diagrams in fenced blocks.
- Run `test:watch-pr-core` and the in-memory `test:statechart-fast` suites by default to shorten workspace tests. Keep the full offline Statechart CLI/replay suite in `test:statechart-offline` for changes to Statechart scripts.
- Run the watch-pr fork identity fixture asynchronously under Node, matching the launcher and avoiding intermittent synchronous subprocess timeouts.
- Keep the Statechart scripts and watch-pr type fixtures clean under repository-wide Oxlint while preserving sparse graph indexes and compile-time assertions.
