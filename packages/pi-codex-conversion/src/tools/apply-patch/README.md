# Native patch response

The [executor](executor.ts) sets `PI_APPLY_PATCH_JSON=1`. The
[native helper](rust/standalone_executable.rs) checks only whether the variable
is set. Any value, including `1` or an empty string, enables the same summary.
With the variable unset, the helper prints only the usual command-line text.

## JSON summary

On success or failure, the helper writes the summary on the last line of
`stdout` if `PI_APPLY_PATCH_JSON` is set. Argument and startup errors produce
no JSON.

The summary omits the `changes` array and file contents. It reports the
following fields:

- `status` is `"success"` or `"failure"`.
- `error` is `null` on success or the error message on failure.
- `exact` is `true` if the helper could record all file changes accurately.
- `result.fuzz` is `0` when `exact` is `true` and `1` otherwise. It does not
  measure how closely the patch context matched.

The path lists in `result` omit duplicates:

- `changedFiles` lists the affected paths, including both ends of a move.
- `createdFiles` lists new paths. Overwriting an existing file does not count.
- `deletedFiles` lists removed paths, including the source of each move.
- `movedFiles` records each move as `old -> new`.

A failure does not undo earlier writes. The path lists report the changes the
helper recorded before the failure.

## Pi tool result

On success, the [Pi tool](tool.ts) returns `OK` if `result.fuzz` is `0`.
If `result.fuzz` is `1`, the success text warns that change details may be
incomplete. The tool keeps the path lists in `details.result`.

For a partial failure, the tool sets `details.status` to `partial_failure` and
reports which targets failed.

## Build provenance

The [patch build script](../../../scripts/build-apply-patch-binary.mjs) writes
`<executable>.provenance.json` next to the binary. A protocol change requires
a [new build of `apply_patch`](../native/README.md) for each bundled target.

The [verifier](../../../scripts/verify-codex-tool-binaries.mjs) runs with
`bun run verify:codex-tool-binaries`. It checks these fields for each binary:

- `schemaVersion` must be `1`.
- `source.repository`, `source.revision`, and `source.inputsSha256` must match
  the bundled source in `src/tools`.
- `binary.sha256` must match the binary. `build.target` must match its platform.
- `build.rustc` must start with `rustc ` and `build.cargo` with `cargo `.

The build records `build.host`, but the verifier does not require it.
