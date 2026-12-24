# Repository Guidelines

## Working practices

- Edit owning source, never installed tooling. Source edits do not update running packages. Validate and report changes.
- Trace failures through supported workflows before fixing them. Synthetic repros or possible interleavings alone don't prove exposure. Respect product tradeoffs; optional capabilities are not defects.
- Document behavior and usage changes. Run focused package checks while editing and `npm run verify` for changes to cross-package dependencies, build, installation or release tooling.
- Link to the documents that own definitions and rules. Usage and contract docs describe current behavior; changelogs, ADRs and issues keep history.

## Branch workflow

- Work on `dev` or a feature branch. Never edit or commit directly on `main`, which holds validated, stable changes.
- Merge features into `dev` first for development and previews. Run applicable checks and follow [Validation](#validation) on the integrated result before merging to `main` at the user's request.

## Implementation principles

- Target only the latest released Pi using its supported public APIs; never modify, patch, or fork Pi, and report unavailable capabilities honestly. Do not maintain backward compatibility with older Pi versions: remove legacy shims and workarounds, and refactor to cleaner or more efficient APIs as Pi evolves.
- Validate unknown values once at the owning boundary and pass typed values inward. Do not revalidate guarantees already made by a schema, constructor, or internal type.
- Do not extract single-use helpers preemptively. Inline the logic unless the helper is reused, hides a genuinely complex boundary, or has a clear independent name that improves the caller.
- Don't add complexity for speculative races or security edge cases. If a fix materially expands scope or needs a product decision, explain the failure mode, likelihood and cost and get agreement first.
- Avoid `try` / `catch` where possible. Comments explain non-obvious intent, constraints, or external API behavior; don't restate code or policy or narrate hypothetical failure scenarios.

## Agent-facing contracts

- Agent-facing text is behavior. Keep contracts, skills, prompt metadata and subagent prompts compact. Default to general-purpose assistance; scope coding assumptions to coding tasks.
- Hide extension internals from agent-facing text, including errors. State what happened, what remains available and an actionable next step. Users own account and configuration decisions; do not invent workflow advice.
- Extend existing tools, not overlapping choices. Do not repeat obvious contracts across names, descriptions, schemas, `promptSnippet` and `promptGuidelines`. Never rewrite prior tool calls or results to integrate a tool.
- Skills and extensions must work for any user. Do not ship personal names, local paths, machine assumptions or private workflows.

## Validation

- Prefer static checks or disposable probes unless the user requests a permanent test, the repository requires one, or existing tests would miss a specific regression. Do not delete existing tests by default. Judge pruning by the failure a test catches and the coverage that would remain, not a contract label.
- If agents misuse tools or ignore prompts, fix the model-facing contract from real-use evidence, not programmatic tests. Tests may cover deterministic parser, executor, result and routing boundaries.
- Put editing hazards and fragile ownership/order constraints in the nearest `AGENTS.md`, not regression suites. Keep runtime validation in owning code. Test behavior, not source text, private call sequences or duplicated dependency algorithms.
- Automated checks and probes use isolated HOME/config/session and an environment allowlist. Keep them offline unless network use is explicitly authorized; registry access requires explicit dependency-installation authorization. Time/process checks need deadlines and cleanup.
- Live sandbox acceptance with real login or models requires explicit user authorization, which may be agreed during planning. Stay within the authorized login and model scope; never expose credentials in output or evidence.
- For end-to-end sandbox acceptance, run consecutive turns in Pi's TUI via Herdr that execute tools and use the guest environment. Probes are insufficient. Refresh the guest candidate after host edits.
- Validate packaged resources and bundled native helpers against released Pi without helper overrides. Report blocked or unperformed acceptance honestly.

## Installation and upstream sync

- Install released `@thelya/*` packages with the matching native command (`pi install npm:<package>` for Pi, `pi-roam plugin install npm:<package>` for Roam), or use a separate complete local install workspace without `.git`. Use normal Bun workspace commands for local installs and update that workspace as a whole. Keep Git history in development. Register packages individually by default; never load an aggregate alongside its members. Don't register the development checkout in real settings or add a custom installer/state file.
- Edit shared logic in the [staging map](scripts/shared-sources.mjs) sources. Never edit staged `pi/extensions/<name>/src/shared/` or `roam/plugins/<name>/shared/` copies. Refresh with `bun run sync:shared` and verify both hosts. Keep upstream npm-only plugins out of the source workspaces.
- Real settings changes require explicit authorization, a verified backup and restore-based rollback.
- Publish only the `@thelya/*` workspace packages, using the [npm publish workflow and script](docs/development.md#npm-发布). Set release versions explicitly; the publisher skips versions already on npm. No Changesets or upstream npm publishing/version automation.
- Preserve upstream licenses, binaries, WASM, vendor files, profiles and pins. Compare and merge upstream changes without overwriting intentional local behavior. Keep the upstream `@howaboua/*` npm dependencies, runtime protocol names and managed bridge markers unchanged by the workspace scope. Use normal SemVer patch increments for local-only releases. When an upstream-tracked package moves ahead of its upstream release, append `；上游 x.y.z` to its version in [UPSTREAM.md](UPSTREAM.md#工作区包).
- Use Git for local changes. Only the upstream-derived packages in [UPSTREAM.md](UPSTREAM.md#工作区包) keep `CHANGELOG.local.md`: state why each behavior, prompt, contract or integration difference exists and what remains active against the pin. Prune absorbed or dropped changes. Pure-local packages omit it. Keep upstream history in `CHANGELOG.md`.

## Rule enforcement

| Layer | Rules | Mechanism |
| --- | --- | --- |
| L1 | ESM entrypoints, public API and host peers | Workspace manifests declare `type: module`. Standalone extension manifests declare `exports` and host peers; `pi-pstack` and `pi-extensions` intentionally omit `exports`. |
| L2 | Types, imports and formatting | Where configured, checks run type-aware Oxlint (`.oxlintrc.json`, including `eslint/no-restricted-imports` for public imports and canonical relative paths), `tsrs` or `tsc`, and `oxfmt --check`. Conversion's `public-tools.ts` is exempt from `typescript/no-explicit-any`. `pi-pstack` runs shell and Node syntax checks plus two `tsc` checks. |
| L2 | Workspace alignment and empty root resources | `scripts/lib/repo-checks.mjs`: `checkManifestAlignment` checks workspace directories, pinned upstream packages, distinct Roam plugin identities, bundle forwarders, runtime assertions and root `UPSTREAM.md`; `assertEmptyRootResources` checks root Pi resource arrays. |
| L2 | Packlists, private home paths and native assets | In `scripts/lib/repo-checks.mjs`, `checkPacklistsAndPaths` uses offline npm packlists and scans packed files for recognized absolute home-path forms, with allowlisted sample usernames. `checkPccOfflineAssets` checks the bundled execution bridges and verifies the Bash WASM against its vendor pin. |
| L2 | Test source-text reads | `scripts/lib/test-source-reads.mjs` detects statically resolvable filesystem reads targeting extension sources, shared modules and Roam plugin code in scanned test directories. |
| L3 | Runtime data and behavior | Owning validators (including `@earendil-works/pi-schema`); `npm test` runs package behavior/state tests and integration tests. |
| L5 | Branch, staged format and cross-OS verification gates | Opt in with `git config core.hooksPath .githooks`. Where present, `.githooks/pre-commit` blocks direct commits to `main` and checks staged formatting; `.githooks/pre-push` runs `node scripts/check.mjs` except for deletion-only pushes. [Verify CI](.github/workflows/verify.yml) runs on `ubuntu-latest` and `windows-latest`. |

Configuring the hook path does not install the hooks. Git runs them only on checkouts containing `.githooks/`: `dev` and feature branches with the hooks, and `main` once the hooks are merged there. Older commits without `.githooks/` do not run these hooks. On a cold checkout, install dependencies and run `npm run build` before `pre-push`.

Run `bun run sync:audit` manually for provenance- or changelog-only changes skipped by Verify CI's `paths-ignore`.

## Pi Roam References

These paths are relative to the repository root after installing workspace dev dependencies. For the same release online, see the [upstream overview](https://github.com/earendil-works/pi/blob/v1.11.0/apps/roam/docs/README.md).

### Official Documentation

- [Documentation overview](node_modules/@earendil-works/pi-roam/docs/README.md)
- [Architecture and core concepts](node_modules/@earendil-works/pi-roam/docs/pi-roam.md)
- [Writing plugins](node_modules/@earendil-works/pi-roam/docs/writing-plugins.md)
- [Plugin structure, contracts, and registries](node_modules/@earendil-works/pi-roam/docs/plugins.md)
- [Standalone apps, routing, and app switching](node_modules/@earendil-works/pi-roam/docs/apps.md)
- [Pages, views, and navigation](node_modules/@earendil-works/pi-roam/docs/page.md)
- [UI extension points and component overrides](node_modules/@earendil-works/pi-roam/docs/ui-extension-points.md)
- [Things, workspaces, and permissions](node_modules/@earendil-works/pi-roam/docs/things.md)
- [Data storage and migrations](node_modules/@earendil-works/pi-roam/docs/data.md)
- [Sessions](node_modules/@earendil-works/pi-roam/docs/sessions.md)
- [Agent runtime and tools](node_modules/@earendil-works/pi-roam/docs/harness.md)
- [Development recipes](node_modules/@earendil-works/pi-roam/docs/recipes.md)
- [Testing](node_modules/@earendil-works/pi-roam/docs/testing.md)
- [Naming](node_modules/@earendil-works/pi-roam/docs/names.md)
- [Migrating to the first Pi Roam release](node_modules/@earendil-works/pi-roam/docs/migrate.md)
- [API reference](node_modules/@earendil-works/pi-roam/docs/target-api.md)

### SDK Source Code

- [Public API](node_modules/@earendil-works/pi-roam/src/api/)
- [Web API](node_modules/@earendil-works/pi-roam/src/web/)
- [Built-in plugin directory](node_modules/@earendil-works/pi-roam/plugins/)

### Built-in Plugin References

- [Coding: The coding app and its workspaces](node_modules/@earendil-works/pi-roam/plugins/coding/README.md)
- [Home: Start page](node_modules/@earendil-works/pi-roam/plugins/home/README.md)
- [Chrome: App shell and app switcher](node_modules/@earendil-works/pi-roam/plugins/chrome/README.md)
- [Onboarding: Home tile and guided tour](node_modules/@earendil-works/pi-roam/plugins/onboarding/README.md)
- [Layout: Pane layout](node_modules/@earendil-works/pi-roam/plugins/layout/README.md)
- [Transcript: Conversation view and composer](node_modules/@earendil-works/pi-roam/plugins/transcript/README.md)
- [Sessions: Session management](node_modules/@earendil-works/pi-roam/plugins/sessions/README.md)
- [Markdown Documents: Example plugin](node_modules/@earendil-works/pi-roam/plugins/markdown-documents/README.md)
- [Control: Plugin management](node_modules/@earendil-works/pi-roam/plugins/control/README.md)

<!-- CODEGRAPH_START -->
## CodeGraph

- If `.codegraph/` exists, use CodeGraph before grep, find or reading code. Otherwise skip it; indexing is the user's decision.
- Before first use, list MCP tools in `exec` with `text(await tools.mcp__codegraph())` or inspect a member with `tools.mcp__codegraph({ tool })`. Load `codegraph_explore` by name if deferred. Use it for locations, dynamic call paths and change impact; name a file or symbol for current line-numbered source.
- Without MCP, use `codegraph explore "<symbols or question>"`.
<!-- CODEGRAPH_END -->
