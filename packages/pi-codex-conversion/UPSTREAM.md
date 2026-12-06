# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/13fedde29c3e29744a4285bcdd6c6eed83d15610/packages/pi-codex-conversion
- Baseline version: 5.1.3
- Upstream history and license: CHANGELOG.md and LICENSE are retained. Nested provenance remains in UPSTREAM_SYNC.md, code-mode/UPSTREAM_SYNC.md, vendor UPSTREAM files and the native rust UPSTREAM files.
- Local history: [CHANGELOG.local.md](./CHANGELOG.local.md) records local changes separately from upstream releases.

## Selected upstream changes adopted

- Structured mode (`normal`) is removed; VM Code is the default and saved Structured settings migrate to VM Code.
- Per-model scope controls (**Automatic**, **All providers**, **Selected models**, and per-model **Default** / **On** / **Off** overrides in `scope.modelOverrides`) replace the old `allProviders` / `additionalProviders` flags, with first-activation migration for previously configured Responses providers, stock Pi provider delegation via `@earendil-works/pi-ai/providers/all` when the adapter is off, encrypted-checkpoint guards when native replay is unavailable, and Reserve model scope checks.
- Nested Code and Notebook tool calls route through Pi's tool selection, allowlists and guards; PCC registers core tools with `defaultActive: false` and records branch format for legacy Code selection recovery. When a replacement (`exec_command` or `apply_patch`) is not callable, the corresponding selected Pi tools remain available inside `exec`.
- Background shell completions use persisted batch tracking (`pendingCompletions` / `acknowledgeCompletions`) delivered at completed `turn_end` / `agent_before_settle` boundaries and on idle wake.
- Partial `apply_patch` failures report changed paths and unfinished edits without reparsing the patch text in TS; patch and execution guidance updates, VM Code missing-closing-brace hints, headless cache-diagnostics guards and Codex response-stream exclusion headers are adopted.
- The manifest pins the Pi 1.7.0 SDK and tsrs `7.1.0-beta.tsrs5`. Bundled native helpers, WASM and vendor pins are unchanged in this update.

## Current local differences

- The package is maintained as a source-loaded workspace package: publication hooks, installation docs, local changelog/provenance, the omitted image benchmark script and the aggregate integration follow this repository's policy rather than the upstream release workflow.
- Standalone Agent Comms remains the owner of Notes/history integration. The local package intentionally omits the upstream `pi-browser` runtime dependency and `/codex voice server connect`, while retaining the local LAN voice page, manual browser access and Codex Live gateway settings.
- Replaced Pi file/shell tool hiding includes `find`, `grep` and `ls` alongside `read` and `bash` whenever `exec_command` is callable (covering nested tools, request declarations, replay and compaction), while preserving callable fallback when `exec_command` is unavailable.
- Direct and nested `exec_command` set `PI_SESSION_ID`, `PI_SESSION_FILE`, `PI_PROVIDER`, `PI_MODEL` and `PI_REASONING_LEVEL` from the current Pi context. Missing values clear inherited ones; the Fish-to-Bash fallback re-exports only present values.
- Persisted active and idle background-shell delivery and briefings retain local `ctx.signal?.aborted` safeguards alongside the local aborted-run briefing and binding-status guards.
- The TS runtime resolves the real installed manifest behind workspace links, checks for the platform-specific tsrs binary before accepting a cached installation and removes incomplete installs before retrying. Windows uses npm's JS entry point and separate compiler input and output streams.
- Pi-aligned request timeouts, WebSocket route retirement, Code/Notebook click-to-expand and render ownership, session/host-process lifetime handling, TS checkpoint validation, MCP envelope/`ALL_TOOLS` guidance, summary-mode `apply_patch` helper invocation and locally rebuilt `apply_patch`/`exec_bridge` helpers retain their local adaptations and provenance.
- Local tests and offline package runners remain separate from upstream probes; no upstream package-wide publication or browser-CDP workflow was introduced.

The remaining TypeScript, WASM, native helpers, vendor trees and profiles are either the selected upstream files or the explicitly retained local artifacts above. Build and native provenance rules live in [development](../../docs/development.md#手动同步上游) and the nearest package documentation.
