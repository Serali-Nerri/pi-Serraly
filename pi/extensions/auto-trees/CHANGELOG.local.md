# Local changes (baseline in repository root `UPSTREAM.md`, [upstream history](./CHANGELOG.md))

- **Standalone workflow.** Use the same `/prime`, `/end git` and voice wording with or without PCC, without depending on its removed prompt-mode API. The existing voice EventBus channel works with an active Pi Live Voice 0.1.1+ session.
- **Configuration.** Report non-object config files with their path. Validate summary settings independently so an invalid field leaves the others usable.
- **Packaging.** Publish as `@thelya/pi-auto-trees` or load from the prepared workspace. Target Pi 1.11.0, Node 24.0.0 and optional `@thelya/pi-codex-conversion` 6.1.0; pin the workspace compiler and formatter for repeatable checks.
- **Marker selection.** Ignore usage entries so a background request (for example, Suggestions) cannot move a marker off the last conversation entry or make `/end` see work that never happened.
