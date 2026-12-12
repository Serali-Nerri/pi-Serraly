# Local changes (baseline in repository root `UPSTREAM.md`, [upstream history](./CHANGELOG.md))

- **Draft validity.** Ignore non-model custom entries so recording completion timing does not invalidate a draft. Messages and context edits still change the leaf. Synchronize enabled prediction history with settled conversations and check the Notes window before requesting and showing drafts.
- **Disabled and malformed state.** With suggestions off, cancel and perform non-human-TUI cleanup without snapshotting the conversation or synchronizing prediction history. Skip malformed persisted assistant blocks so an invalid reply alone cannot trigger a request.
- **Packaging.** Publish as `@thelya/pi-suggestions` or load from the prepared workspace. Keep static checks and target Pi 1.10.0 and Node 24.0.0. No requests are made by default with no model selected.
