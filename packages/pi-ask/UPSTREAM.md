# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f/packages/pi-ask
- Baseline version: 0.0.24
- Upstream history and license: CHANGELOG.md and LICENSE are retained.
- Local history: [CHANGELOG.local.md](./CHANGELOG.local.md) records workspace-specific behavior changes.

## Current local differences

- The workspace manifest omits npm publishing hooks and ships the local provenance and changelog. The README uses the prepared workspace and native Pi registration.
- The outdated Pi Codex Conversion Code Mode error in `index.ts` names the 5.2.0 optional peer floor; upstream still names 3.0.24.

Other runtime TypeScript sources match the selected upstream baseline.
