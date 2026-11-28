# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/13fedde29c3e29744a4285bcdd6c6eed83d15610/packages/pi-github-watch
- Baseline version: 0.0.10 (at the selected snapshot, upstream aligned Pi 1.7.0 and optional Pi Codex Conversion 5.1.3 pins/peers)
- Runtime source: `index.ts` and all files under `src/` match the upstream 0.0.10 implementation.
- Upstream history and license: CHANGELOG.md and LICENSE are retained.

## Current local differences

- package.json retains this workspace's provenance/local-history file list and `engines.node >=22.19.0`, removes npm publication lifecycle hooks, and records the Pi 1.7.0 / PCC 5.1.3 development line.
- No local repository-watch implementation remains. The `Repository` target, issue/PR discovery, new-thread delivery and related setup behavior remain discarded in favor of the upstream baseline, per the sync decision.

The extension remains opt-in and session-scoped; loading it does not contact GitHub. The local historical record is in [CHANGELOG.local.md](CHANGELOG.local.md), while current usage is defined by the upstream [README.md](README.md).
