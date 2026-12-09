# Local changes (baseline in repository root `UPSTREAM.md`, [upstream history](./CHANGELOG.md))

- **Notes interaction.** With window requests off, `defaultActive: false` keeps `new_context` inactive by default on new windows and branches. `/tree` can restore a branch point that recorded the tool declaration, but `newWindowRequests` still gates rollover requests from the tool. Context-window and reminder cards expand on a left-click anywhere on the card as well as by keyboard.
- **Notes storage.** Resolve branch revisions and deletes before reading SQLite bodies, so discarded notes incur no body reads. Keep two-entry saved-session load reuse to bound memory.
- **Board receipts and viewer.** Deduplicate seen IDs across native and external receipts. Scope viewer point reads to the selected board before aggregating posts.
- **Packaging.** Publish as `@thelya/pi-agent-comms` with the pinned upstream Core runtime. Local installs use the prepared workspace rather than the development checkout.
