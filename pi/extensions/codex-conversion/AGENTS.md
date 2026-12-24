- Codex prompts and tools in Pi. Provider transport and native compaction → `@howaboua/pi-codex-provider`. Both stand alone. Optional collaboration over Pi events only; no provider imports.
- Nested adapters preserve declared `structuredContent` after protected-output checks. Protected results: opaque receipts, never JS data.
- One prompt style, telegraphic, for every model in scope. Replaces Pi’s stock scaffold. A user’s own system prompt stays, with ours appended. Preserve other extensions’ wording. Keep behaviour separate from runtime mechanics.
- `DEFAULT_CODEX_CONVERSION_CONFIG` is the recommended preset. `/pcc recommended` goes back to it. Nothing that costs quota, needs an account or is taste.
- README: foldable, for people, no APIs or developer setup.
- Name the engine in the status line from `EXECUTION_MODE_LABELS`. It isn’t a setting.
- Run bundled helpers directly. Rebuild checkout, don't patch npm install. Web/image: TS packages. `tools.customRustBinariesDir`: filename-based helper override. Incompatibility errors point there, no loader noise.
- Keep session startup offline. Verify the six bundled `exec_bridge` targets with `bun run verify:codex-tool-binaries`. Run the scoped formatter; never reformat vendor or Cargo inputs.
- Instructions → `src/developer-messages.ts`. `trySendCodexDeveloperCustomMessage` preserves rendering; false = unsent → `pi.sendMessage`. Delivery errors throw.
- Preserve chronological developer carriers and UI/history identity. Provider owns Responses projection when present. Toolkit-only Responses use the shared text carrier. No system-prompt updates.
- Edit `shared/codex-conversion/`, `shared/persistent/` and `pi/shared/persistent-mode/` at the repository root, never generated `src/shared/`. Run `bun run build` before testing public imports.

## Upstream routes

Do not change these source pins when updating dependencies. OpenAI Codex paths are relative to `codex-rs/`:

- `apply-patch/src/`: TypeScript translation in `shared/codex-conversion/patch/`, used by both hosts. Pin and changes: its `LICENSE.md`. Each host supplies a `PatchEnvironment`.
- `utils/pty/src/`: `src/tools/rust/crates/codex-utils-pty/UPSTREAM`. Shell adapts `exec-server/src/local_process.rs`, pin `src/tools/exec/rust/UPSTREAM`; not a copied server.
- `vendor/tree-sitter-bash/`: WASM from the npm tarball pinned in `UPSTREAM`. No native install hook.
