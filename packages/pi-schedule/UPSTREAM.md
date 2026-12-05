# Behavioral provenance

This is an **original TypeScript implementation**, not a fork of Google Antigravity or another Pi scheduler. There is no copied Google implementation, binary, disassembly, protocol client or credential handling in this package.

## Reference

- Behavioral target: the new `oneharness.ScheduleTool` path in **Antigravity CLI 1.5.23**, not the older `cortex.ScheduleSubHandler` path that coexists in the same release.
- Official release: <https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.23>.
- Official repository snapshot: `184beb31c46ed7c8c5865f99cf6c80c28a5c6208`.
- The checked mac_arm64 archive SHA-256 is `98bd322ad95bb05f874082d401d6948ccc1cf653333b4c3e9e0235f4f51da407`; its binary SHA-256 is `11b89f933b5657a42eb487f3ba20ede6520441989d89776a4a30a41ceb4b7744`.
- The [owning research document](../../docs/research/antigravity-1.5.23.md) records source addresses, static evidence, algorithm specifications, public changelog links and unverified runtime paths. The official program was not executed for this implementation.

The independent design preserves immediate-return scheduling, one-shot timers, the supported message-cancellation condition, iteration limits, stable FNV jitter, the logical cron-slot calculation and whole-second `@every` behavior. The [README](README.md) owns current usage and Pi differences: session/task identity substitution, millisecond precision, calendar/DST boundaries, unsupported sender/daemon semantics, delivery events and resource cleanup.

Google's public CLI repository and checked archive do not provide CLI source or an open-source license. Their contents are not relicensed by this package. Public behavior and independently recorded static observations are references, not an upstream source-code baseline.

## Runtime libraries

- **Croner 11.0.1**, <https://github.com/Hexagon/croner>, MIT. Used only through public constructors and `nextRun`/date-conversion APIs to parse calendar expressions and calculate dates. This package never supplies a callback, names a Croner job or uses Croner's scheduler. Croner is an ordinary pinned dependency; its own license remains in its distribution.
- **`@earendil-works/pi-schema` 1.7.0**, MIT. Native JSON Schema builders and a single argument-validation boundary. The public tool schema has root object properties for provider compatibility; the local closed action union enforces action-specific fields.
- **Pi coding-agent and TUI 1.7.0+** are runtime peers. Only their public extension, message and component APIs are used. No Pi modifications or private-source imports are required.

The [MIT license](LICENSE) covers the original files in this package. [CHANGELOG.local.md](CHANGELOG.local.md) records their local evolution; there is no invented upstream release history.
