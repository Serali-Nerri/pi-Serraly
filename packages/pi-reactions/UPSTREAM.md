# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f/packages/pi-reactions
- Baseline version: 0.0.3. The renderer uses bracket access for `outputPad` under Pi 1.8.0's indexed settings type. Runtime behavior, defaults, upstream CHANGELOG.md and MIT LICENSE are unchanged.
- The package loads from source, either individually or through the local aggregate. The manifest aligns Pi 1.8.0 and optional Pi Codex Conversion 5.2.0, omits npm publication hooks, specifies the workspace's Node floor and ships the local provenance and [changelog](CHANGELOG.local.md). Installation instructions use the prepared workspace.
