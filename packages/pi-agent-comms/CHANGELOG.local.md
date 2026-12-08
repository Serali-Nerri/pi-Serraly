# Local changes ([baseline](../../UPSTREAM.md), [upstream history](./CHANGELOG.md))

- **Notes interaction.** Keep `new_context` inactive by default so `/tree` cannot enable it with window requests off. Context-window and reminder cards expand on a left-click anywhere on the card as well as by keyboard.
- **Notes storage.** Resolve branch revisions and deletes before reading SQLite bodies, so discarded notes incur no body reads. Keep two-entry saved-session load reuse to bound memory.
- **Board receipts and viewer.** Deduplicate seen IDs across native and external receipts. Scope viewer point reads to the selected board before aggregating posts.
- **Workspace delivery.** Source-load from the prepared installation workspace instead of publishing to npm or registering the development checkout in real Pi settings.
