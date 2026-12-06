# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f/packages/pi-shepherdr
- Baseline version: 1.0.7
- Upstream history and license: CHANGELOG.md and LICENSE are retained.
- Local history: [CHANGELOG.local.md](./CHANGELOG.local.md) records workspace-specific integration and reliability changes.

## Selected upstream changes adopted

- Shepherdr 1.0.7 discovers actions with `{}`, accepts explicit `wait: false` for tasks, reattaches after Core reconnects, and transfers large saved history in bounded chunks. See [CHANGELOG.md](./CHANGELOG.md) for the upstream changes.
- Shared context and Board use Agent Comms 0.0.9. Codex relationship discovery uses the pinned `@howaboua/pi-codex-wire@0.0.1` contract, so Pi Codex Provider can supply linkage without Pi Codex Conversion.

## Current local differences

- Installation uses the prepared workspace, without publish hooks. Provenance and the local changelog ship with the package. The Code Mode compatibility message names PCC 5.2.0, and the Core floor remains 0.1.21.
- Native turn settlement, bounded parent-read retries and notice severity, Windows acknowledged-close handling, helper attachment startup and cleanup, affected-session monitor refresh, status pre-filtering, and bounded saved-session caching remain in place. Core transport-loss reporting preserves the local notice severity and intentional-close behavior.
- Saved Notes resolve only through Agent Comms. Retained attachment failures point to Agent Comms; upstream's legacy remote-storage attachment API is gone. The [watch-restore documentation](./README.md#agent-calls) distinguishes restoring live reporting from clearing a saved opt-out.
- Local regression tests cover attachment startup/cleanup, settlement and parent supervision. They are retained as package-owned offline checks.

Core-native resources and bundled profiles follow the selected 1.0.7 baseline.
