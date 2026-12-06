# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f/packages/pi-codex-conversion
- Baseline version: 5.2.0 (Pi 1.8.0, `@howaboua/pi-codex-wire` 0.0.1, tsrs `7.1.0-beta.tsrs7`)
- History and licenses: [CHANGELOG.md](./CHANGELOG.md), [LICENSE](./LICENSE), and the original licenses and pins under `code-mode/`, `src/tools/`, and `vendor/`. See [CHANGELOG.local.md](./CHANGELOG.local.md) for local history.

## Adopted from 5.2.0

- Conversion owns tools, prompts and execution modes. Transport, usage, provider controls, compaction and replay moved to [Pi Codex Provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.0.1). The shared protocol dependency backs the retained compaction and agent-relationship exports. Voice, LAN and host settings moved to [Pi Live Voice](https://www.npmjs.com/package/@howaboua/pi-live-voice/v/0.1.1); the former custom Codex Live gateway fields were not ported.
- Adopted upstream's exact `view_image` sources, six helpers and Pi model-registry fallback settings, plus the six upstream `exec_bridge` helpers and Rust sources with a serial TypeScript poll queue and session-owned termination.
- Adopted server-grouped MCP, protected tool delivery, empty-call discovery, `tools.models`, capability-gated auto reasoning, chronological time reminders and visible nested-error tracking.

## Local differences

- Keep Pi's selected `read`, `bash`, `find`, `grep` and `ls` as fallbacks. Hide them behind callable `exec_command` in nested tools and carry the hidden declarations through the provider layout for replay and compaction.
- Preserve the five current-session `PI_*` variables in direct and nested shells, the UTF-16 replay-tail copy, and abort safeguards for context briefings, shell delivery, binding inventories and execution-host setup.
- Keep the local summary-only `apply_patch` protocol and the six rebuilt helpers with their original provenance. New native builds use thin LTO and accept `RUST_TARGET`; the verifier recognizes the retained hashes only against the exact compatible 5.2.0 source inputs.
- Keep the TS Notebook's runtime-package resolution, npm-cache validation, Windows compiler transport and checkpoint adaptations, plus independent trace expansion, row-owned render state, and title/error-only nested `view_image` cards. Keep concise inline `content(blocks)` guidance in `exec` descriptions so envelopes and strings are routed through `text()`.
- Build and register from the prepared installation workspace. Keep startup offline, local tests and the disabled legacy CDP examples; omit npm publication, browser-CDP synchronization and the image benchmark with its external coupling.

See [development](../../docs/development.md#手动同步上游) for the workspace sync process.
