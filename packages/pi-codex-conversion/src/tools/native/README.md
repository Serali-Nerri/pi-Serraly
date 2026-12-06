# Bundled native builds

From the package directory, rebuild a generic helper with:

```sh
bun run build:native-tool codex-exec-shim exec_bridge
```

The current platform is the default. Pass `--target <Rust target>` or set
`RUST_TARGET` to cross-build for one of the six bundled Apple Darwin, GNU Linux
or Windows MSVC targets. Both build scripts accept these selectors. The
build uses Cargo's explicit target output, including `CARGO_TARGET_DIR` when set;
`CODEX_TOOLS_SOURCE_DIR` selects a different native source workspace. Install the
matching Rust standard library, C compiler/linker and SDK/sysroot separately.
SDK download and licence acceptance are not part of the build script.

Patch helper builds record additional source/binary provenance; see the
[patch response and build contract](../apply-patch/README.md).

The exec helper follows the upstream request loop. The TypeScript bridge
queues background reads serially and tracks sequence and decoder state per
process. A terminate request kills the process group without discarding its
exit observation.

The retained patch binaries keep their original, pre-sync provenance. The
verifier accepts that source digest only for the exact 5.2.0 workspace inputs
that change the shared release profile and remove an exec-only dev dependency.
It still checks each retained binary's hash and target.
