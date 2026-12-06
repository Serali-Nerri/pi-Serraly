# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f/packages/pi-live-voice
- Baseline: 0.1.1 for Pi 1.8.0, with `@howaboua/pi-browser` 0.0.18.
- Retained: OpenAI, Grok and Gemini runtime behavior, unmodified bundled audio helpers and licenses, and upstream [CHANGELOG.md](./CHANGELOG.md).
- Local differences: prepared-workspace registration, explicit host-settings build, package allowlist and no publication hooks. The OpenAI WebSocket source references the existing proxy declaration so type checking the public TypeScript entry also works from the aggregate. The old toolkit's custom Codex Live gateway is not part of this import. See [CHANGELOG.local.md](./CHANGELOG.local.md).
