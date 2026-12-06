# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f/packages/pi-github-watch
- Baseline version: 0.0.11
- Runtime source: `index.ts` and all files under `src/` match upstream.
- Upstream history and license: CHANGELOG.md and LICENSE are retained.

## Current local differences

- The manifest records Pi 1.8.0 and optional Pi Codex Conversion 5.2.0, retains this workspace's provenance and local history files and Node.js 22.19 minimum, and omits npm publication hooks.
- No local repository-watch implementation remains. The `Repository` target, issue/PR discovery, new-thread delivery and related setup behavior remain discarded in favor of the upstream baseline, per the sync decision.

The extension remains opt-in and session-scoped; loading it does not contact GitHub. The local historical record is in [CHANGELOG.local.md](CHANGELOG.local.md), while current usage is defined by the upstream [README.md](README.md).
