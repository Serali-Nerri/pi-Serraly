# Local changes relative to upstream 0.0.19

The current upstream release notes are in [CHANGELOG.md](CHANGELOG.md). [UPSTREAM.md](UPSTREAM.md) owns the current split.

- Validate image payloads and response metadata before writing artifacts while retaining usage on failure. Validate Codex account claims without exposing token contents in diagnostics.
- Test Responses API support without narrowing non-Responses models away, and check model presence explicitly during authentication fallback.
- Use Pi's public model registry and narrow the HTTP response header surface to what Imagegen reads.
- Validate saved-image details before using them as a Code Mode fallback, so malformed results still return their text.
- Read the outdated Code Mode diagnostic's requirement from Imagegen's peer range so it stays in sync with the manifest.
- Declare Pi AI as a host peer and development dependency for the imported model and header types. Align Undici and Node types with the workspace and keep agent instructions out of the package.

## Upstream 0.0.19 alignment

- Remove the unused `IMAGE_CONTEXT_GUIDANCE` export from `src/contract.ts`; upstream `SELECTOR_GUIDANCE` covers it.
- Align the outdated Code Mode diagnostic with the optional Pi Codex Conversion 5.2.0 peer floor. Preserve the settings-aware schemas, gateway routing and image input validation.
- Record gateway tokens without estimating costs from official OpenAI rates, which do not describe gateway billing.
- Declare the Codex HTTP client's `proxy-from-env` import so standalone and aggregate type checks agree without changing proxy behavior.

## Pi 1.7.0 / PCC 5.1.3 alignment (`13fedde`)

- Align Pi 1.7.0 and optional Pi Codex Conversion 5.1.3 pins, peers, docs and the outdated-PCC Code Mode error message in `index.ts` while retaining the local gateway settings, validation, custom-model schema and text-only tool card rendering.

## Upstream 0.0.18 alignment

- Adopt upstream 0.0.18's shortened validation, Codex login/provider and configured-provider access errors alongside Pi 1.6.1 and optional Pi Codex Conversion 5.1.2 alignment (including the outdated-PCC Code Mode error message in `index.ts`), while retaining configurable Images API base URL, Pi credential provider, custom image model, gateway-aware missing-credential and access-rejection errors in `src/execute.ts`, local input/size validation and text-only tool card rendering.

## Upstream 0.0.17 alignment

- Adopt upstream 0.0.17's compact help and Code Mode entry registration while retaining the configurable Images API base URL, Pi credential provider, custom image model, JSON edit request format and local input/size validation.

## Upstream 0.0.15 alignment

- The upstream text-only renderer now covers the earlier local duplicate-preview fix. Retain the settings-aware schema call for gateway and custom-model controls.

## Unreleased

- Use Node's native CRC32 for PNG integrity checks, retaining chunk validation without the per-bit JavaScript loop.
- Reject local API edit inputs that cannot fit the encoded data-URL limit before reading or encoding them; Codex's larger-input policy is unchanged.
- Rebase the gateway settings and still-image schemas onto upstream 0.0.14's Pi-native schema migration; require Pi Codex Conversion 4.0.10 for optional Code Mode integration.
- Port the validated gateway adaptation onto upstream 0.0.13, retaining the release's Code Mode help and Pi Codex Conversion 4.0.9 minimum.
- Add configurable Images API base URL, Pi credential provider and custom model to `/imagegen`, without changing Codex OAuth routing or introducing fallback.
- Preserve all six upstream quality choices when switching models. Custom models use still-image controls and omit preset-only complexity; existing preference files remain valid.
- Use native Pi settings dialogs with file/UI boundary validation and correctly offset mouse input.
- Delegate result-image display to Pi instead of drawing a second preview in the tool card, leaving model-visible content unchanged.
