# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/13fedde29c3e29744a4285bcdd6c6eed83d15610/packages/pi-agent-comms
- Baseline version: 0.0.8
- Upstream history and license: `CHANGELOG.md` and `LICENSE` are retained.

## Current local differences

- The package is maintained as a source-loaded workspace package. Publication hooks are removed, and workspace provenance/local history are shipped explicitly.
- Installation and source-checkout guidance uses this repository's prepared installation workspace rather than registering the development checkout directly in real Pi settings.
- Board/Notes protocols, saved-data paths and public integration exports follow upstream 0.0.8 (Pi 1.7.0 and optional Pi Codex Conversion 5.1.3), including unified idle-rollover eligibility for input and custom deliveries and newest-first Board help; Shepherdr consumes those exports directly for shared context and Board routing.
- Local adaptations remain in place: `src/notes/tools.ts` registers `new_context` with `defaultActive: false` so `/tree` navigation does not auto-enable it when window requests are off; `src/notes/window-message.ts` adopts upstream 0.0.7's caret headers and keyboard-synced `views` state while accepting left-clicks anywhere on the context-window/reminder card rather than only the header row; `src/notes/notes.ts` and `src/notes/saved-session-access.ts` retain deferred SQLite body reads and bounded two-entry saved-session load reuse; and `src/board/archive.ts`, `src/board/awareness.ts` and `src/board/viewer/archive.ts` retain uncorrelated unread membership, seen-ID deduplication and board-scoped viewer queries.

Agent Comms replaces the former standalone `pi-agent-board` and `pi-notes-compaction` packages in this workspace. Existing saved data remains owned by Agent Comms at runtime; deleting the old source packages does not delete user data.
