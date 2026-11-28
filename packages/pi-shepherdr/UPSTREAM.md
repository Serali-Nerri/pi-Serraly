# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-pi-stuff/tree/13fedde29c3e29744a4285bcdd6c6eed83d15610/packages/pi-shepherdr
- Baseline version: 1.0.6
- Upstream history and license: CHANGELOG.md and LICENSE are retained.
- Local history: [CHANGELOG.local.md](./CHANGELOG.local.md) records workspace-specific integration and reliability changes.

## Selected upstream changes adopted

- 1.0.6 breaking action consolidations are adopted: `send` takes `message` or `task` (with `wait: true` for task waiting, replacing `assign`), `watch` requires `enabled: true | false` (replacing `unwatch`), `sharing` takes `operation: "attach" | "detach"` and `scope: "context" | "board" | "both"` (replacing `attach` and `detach`), `prepareArguments: parseAgentsRequest` validates requests before execution, and help/prompt guidance clarifies `agents`, `hc` and `herdr-app` boundaries.
- Shepherdr's shared-context and Board integrations consume Agent Comms 0.0.8's public exports and align with Pi 1.7.0 and optional Pi Codex Conversion 5.1.3.

## Current local differences

- package.json, README.md and index.ts use the prepared installation workspace, provenance files, local changelog, Pi 1.7.0 / PCC 5.1.3 floors (including the outdated-PCC Code Mode error message), Core 0.1.21 floor, Agent Comms-only sharing documentation and the explicit watch-restore documentation (`watch` with `enabled: true` clears a saved opt-out while sending a `task` restores live reporting without clearing the saved opt-out) rather than the upstream npm publication workflow.
- The local Core 0.1.21 compatibility floor, native turn baseline, bounded parent-read retry, Windows close handling, attachment startup/cleanup, affected-session monitor refresh, status pre-filtering in discovery (`src/agents-discovery.ts`), Agent Comms-only saved-notes module resolution (`src/remote/notes-reader.mjs`), Agent Comms-oriented remote-attachment errors (`src/attachment-notes.ts`) and bounded saved-session cache remain in place.
- Local regression tests cover attachment startup/cleanup, settlement and parent supervision. They are retained as package-owned offline checks.

Other runtime sources, Core-native resources and bundled profiles match the selected 1.0.6 baseline apart from the explicit Agent Comms integration and reliability boundaries above.
