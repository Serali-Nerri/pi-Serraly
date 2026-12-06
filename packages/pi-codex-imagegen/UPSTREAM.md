# Upstream provenance

- Source: https://github.com/IgorWarzocha/howaboua-agent-stuff/tree/596ca1aa8a11252a0d8ac1025f31362e8a55757f/packages/pi-codex-imagegen
- Baseline version: 0.0.19
- Upstream history and license: CHANGELOG.md and LICENSE are retained. UPSTREAM_SYNC.md and the nested upstream license remain in place.
- Local history: [CHANGELOG.local.md](./CHANGELOG.local.md) records the gateway and validation adaptations.

## Current local differences

- The package uses this repository's prepared installation workspace, provenance files and local changelog instead of the upstream npm publication workflow. The outdated Pi Codex Conversion Code Mode error in `index.ts` names the 5.2.0 optional peer floor.
- The Codex HTTP client uses a local type declaration for `proxy-from-env` rather than suppressing import errors; it works with or without the aggregate.
- The local image-generation parameter refresh passes the complete settings object so gateway and custom-model controls remain available after settings changes; the upstream access-only refresh is not sufficient for this workspace.
- API settings retain the local explicit base URL, Pi credential-provider ID and custom image model. Official defaults and Codex OAuth routing remain separate; gateway credentials are never written into the imagegen settings file, and `src/execute.ts` retains gateway-aware missing-credential and access-rejection errors without claiming built-in `openai` credentials or fallback requests.
- Configured gateways report token usage without applying official OpenAI price estimates, even if the gateway uses an OpenAI preset model ID.
- Custom models retain the upstream quality choices but expose only still-image controls. Preset-only complexity, GIF and SVG controls stay aligned across settings, request validation and Code Mode schemas.
- Local input boundaries retain PNG chunk integrity validation, encoded data-URL size admission before reading local files, and the distinction between Codex's larger edit inputs and OpenAI API limits.
- The `/imagegen` Access setting description reflects the configurable API endpoint and credential provider rather than assuming built-in `openai` credentials. Code Mode registration uses upstream compact usage and schema help, and Pi continues to own result-image display without drawing a duplicate preview in the tool card.

Usage is defined in [README.md](README.md); the Codex reference and review history remain in [UPSTREAM_SYNC.md](UPSTREAM_SYNC.md).
