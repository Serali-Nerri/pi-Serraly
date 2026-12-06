# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/4006488d10e01b7da55c3ebac5b0a7913005ba00/packages/pi-auto-trees
- Baseline version: 0.1.19
- Upstream history and license: CHANGELOG.md and LICENSE are retained.

Upstream [596ca1aa](https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f) does not ship `pi-auto-trees`. This package is intentionally retained from the 0.1.19 baseline as a local standalone extension.

## Current local differences

- package.json removes npm publication hooks and ships the local provenance and changelog.
- README.md uses a separately prepared installation workspace and native Pi registration, states the supported host and optional Pi Codex Conversion versions, and keeps a local development flow without a pack dry run.
- Commands and voice announcements use the standalone prompt wording, independent of PCC's Heavy setting. The removed PCC `prompt-mode` export is not required.
- The manifest targets Pi 1.8.0 and optional PCC 5.2.0. With voice moved out of PCC, an active `pi-live-voice` 0.1.1 or newer session receives announcements on the retained realtime voice prompt EventBus channel. See [local history](CHANGELOG.local.md).
