# Local changelog

## Upstream 0.1.1 import

- Import the three upstream voice runtimes and unmodified audio helpers. Legacy voice migration follows upstream; the old toolkit's custom Codex Live gateway is not carried forward.
- Build the Node host-settings export during the workspace build instead of an npm lifecycle hook. Register from the prepared installation workspace and keep bundled helper provenance out of formatting.
- Reference the bundled `proxy-from-env` declaration from its consumer so the aggregate can type-check the public TypeScript entry without relying on Live Voice's tsconfig.
