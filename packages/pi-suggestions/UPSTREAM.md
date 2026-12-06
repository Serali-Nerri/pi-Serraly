# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f/packages/pi-suggestions
- Baseline version: 0.0.5
- Upstream history and license: CHANGELOG.md and LICENSE are retained.
- Local history: [CHANGELOG.local.md](./CHANGELOG.local.md) records the local invalidation and disabled-session decisions.

## Current local differences

- The manifest and README retain the workspace installation and static checks, with Pi 1.8.0 dev pins and peer floors.
- In addition to upstream's usage-entry filter, draft validity ignores non-model custom state appended by other extensions. Custom messages and context edits still change the draft's leaf. Enabled sessions synchronize prediction history with the settled conversation and check the Notes window before requesting and showing a draft.
- Disabled suggestions skip settled-event conversation snapshots and prediction synchronization after cancellation and non-human-TUI cleanup.

Suggestions remain off with no model selected; importing or registering the package does not enable model requests.
