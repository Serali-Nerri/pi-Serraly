# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f/packages/pi-codex-provider
- Baseline: 0.0.1 for Pi 1.8.0, with `@howaboua/pi-codex-wire` 0.0.1.
- Retained: upstream transport, replay and compaction split, [CHANGELOG.md](./CHANGELOG.md), [LICENSE](./LICENSE), [UPSTREAM_SYNC.md](./UPSTREAM_SYNC.md) and the vendored tokenizer and its provenance.

## Local differences

- Normal Codex turns have no implicit response-header or idle deadline. Positive `timeoutMs` bounds SSE headers or WebSocket idle waits; zero disables it. SSE bodies remain cancellable without an idle timer. Setup, prewarm and recovery budgets are unchanged.
- The WebSocket cache retires superseded finalized handshake routes. In-flight leases close on release; retirement does not clear canonical replay or session-wide SSE fallback. Keep upstream's idle-socket reuse on tree navigation.
- Build and register from the prepared workspace without npm publication hooks. Keep provenance and license files in the package allowlist. See [CHANGELOG.local.md](./CHANGELOG.local.md).
