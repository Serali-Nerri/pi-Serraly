# Bundled native builds

The build commands run from `packages/pi-codex-conversion`:

- `bun run build:apply-patch` builds `apply_patch` and writes its
  [provenance record](../apply-patch/README.md#build-provenance).
- `bun run build:native-tool` builds `view_image` by default.
- `bun run build:native-tool codex-exec-shim exec_bridge` builds `exec_bridge`.

## Build options

`--target <Rust target>` overrides `RUST_TARGET`. If neither is set, both
scripts build for the current platform. The
[`applyPatchPlatforms` map](../../../scripts/build-apply-patch-binary.mjs)
lists the supported Rust targets.

For example, this command builds `apply_patch` for Intel Macs:

```sh
bun run build:apply-patch --target x86_64-apple-darwin
```

Cross-builds require the target's Rust standard library, C compiler, linker,
and SDK or sysroot. Neither script downloads SDKs or accepts licences.
Cargo receives the target-specific compiler and linker settings.

The default workspace is `src/tools`. Each script accepts a different override:

- `build:apply-patch` accepts a directory argument. `APPLY_PATCH_SOURCE_DIR`
  takes precedence over that argument.
- `build:native-tool` uses `CODEX_TOOLS_SOURCE_DIR`.

`CARGO_TARGET_DIR` defaults to `target`. Both scripts resolve relative values
against the selected workspace. They copy the executable from
`<target directory>/<Rust target>/release/`.

## Exec helper

The exec helper follows the upstream request loop. The TypeScript bridge
queues background reads serially and tracks sequence and decoder state per
process. A terminate request kills the process group without discarding its
exit observation.
