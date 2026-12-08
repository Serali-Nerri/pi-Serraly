# Local changes (baseline in repository root `UPSTREAM.md`, [upstream history](./CHANGELOG.md))

- **Standalone workflow.** Use the same `/prime`, `/end git` and voice wording with or without PCC, without depending on its removed prompt-mode API. The existing voice EventBus channel works with an active Pi Live Voice 0.1.1+ session.
- **Configuration.** Report non-object config files with their path. Validate summary settings independently so an invalid field leaves the others usable.
- **Workspace delivery.** Source-load from the prepared installation workspace without publishing hooks. Target Pi 1.8.0, Node 22.19.0 and optional PCC 5.2.0; pin the workspace compiler and formatter for repeatable checks.
