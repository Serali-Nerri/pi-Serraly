# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f/packages/pi-agent-comms
- Baseline version: 0.0.9
- Upstream history and license: `CHANGELOG.md` and `LICENSE` are retained.

## Current local differences

- The package is maintained as a source-loaded workspace package. Publication hooks are removed, and workspace provenance/local history are shipped explicitly.
- Installation and source-checkout guidance uses this repository's prepared installation workspace rather than registering the development checkout directly in real Pi settings.
- `src/notes/tools.ts` keeps `new_context` inactive by default so `/tree` does not enable it when window requests are off. `src/notes/window-message.ts` accepts left-clicks anywhere on the context-window or reminder card, in addition to keyboard expansion.
- `src/notes/notes.ts` defers SQLite body reads until the selected branch's surviving revisions are known, including after deletes. `src/notes/saved-session-access.ts` retains bounded two-entry saved-session load reuse.
- `src/board/awareness.ts` deduplicates seen IDs from both native and external receipts. `src/board/viewer/archive.ts` constrains point reads by board ID before aggregating posts.

Upstream moved Board archive execution to the pinned npm dependency `@howaboua/agent-comms-core@0.0.2`. The deleted `src/board/archive.ts` and its local SQL `NOT IN` unread-query optimization are not carried into the dependency. The read-only viewer and seen-ID deduplication remain local.

Agent Comms replaces the former standalone `pi-agent-board` and `pi-notes-compaction` packages in this workspace. Existing saved data remains owned by Agent Comms at runtime; deleting the old source packages does not delete user data.
