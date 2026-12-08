# pi-extensions

Optional local aggregate that exposes fourteen member extensions as independently switchable Pi entries. Installing packages individually remains the default.

This private package depends on nine workspace extensions and five pinned npm extensions. Its member set differs from the `@howaboua/pi-extensions` npm bundle; see the repository root `UPSTREAM.md`.

## Requirements

- Pi 1.8.0 or newer.
- Node.js 22.19 or newer.
- Agent orchestration also needs the runtime prerequisites listed in `packages/pi-shepherdr/README.md` (Install).
- GitHub watches need an authenticated `gh` CLI; see the Install section of the [GitHub Watch README](https://www.npmjs.com/package/@howaboua/pi-github-watch/v/0.0.11).
- A separate installation workspace prepared as described in the repository's `docs/development.md` (本地安装工作区). Pi loads local packages in place without installing dependencies or building outputs.

## Included packages

| Package               | What the aggregate activates                                                                                    |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `pi-codex-conversion` | Codex-style tools and prompts, tool execution, Code and Notebook integration, and tool cards.                 |
| `pi-codex-provider`   | Codex transport, encrypted compaction, OpenAI controls, and quota tracking.                                     |
| `pi-live-voice`       | Realtime voice, dictation, and optional LAN browser controls.                                                   |
| `pi-ask`              | Interactive questions, review triage and human handoff.                                                         |
| `pi-codex-imagegen`   | Image generation and editing tools.                                                                             |
| `pi-agent-comms`      | Agent Notes, History, Board, context windows and the read-only Board viewer.                                     |
| `pi-auto-trees`       | The `/marker`, prime and `/end` session workflow.                                                               |
| `pi-shepherdr`        | Herdr multi-agent orchestration, including its Agent Comms Board integration.                                  |
| `pi-suggestions`      | Next-prompt drafts in the empty editor and the `/suggestions` settings command.                                 |
| `pi-github-watch`     | The `github_watch` tool for opt-in issue/PR feedback and Actions run notifications in the current session.       |
| `pi-reactions`        | Feedback buttons below finished replies. The first load creates `reactions.json`; no shortcuts are bound by default. |
| `pi-ui`               | Thinking, footer, activity-completion hints, sticky user messages and opt-in session naming.                    |
| `pi-session-recap`    | Manual and idle session recap cards.                                                                            |
| `pi-schedule`         | Requested same-session timers, cron notifications, and task management.                                         |

Enabling Agent Comms and its Notes feature provides Notes/History; session auto-pruning remains off by default. Suggestions' prediction requests remain off by default; see `packages/pi-suggestions/README.md` for setup. Recap's idle automatic mode is on by default and makes model requests; existing member settings are preserved. See each member's README for configuration. `context-view` and other extensions outside this repository remain separate installs.

The aggregate registers each member's public default extension entry, without separate changelog entries. Pi's native update notices cover the registered package, not its dependencies. The aggregate has no `CHANGELOG.md` for Pi to display; individual member registrations retain their native notices.

The manifest lists one entry per member under `extensions/`. All are enabled by default. `pi config` lists each file separately under the package's **Extensions** group, so members can be switched independently.

For example:

```text
Extensions
  [x] pi-codex-conversion.ts
  [x] pi-codex-provider.ts
  [x] pi-live-voice.ts
  [x] pi-ask.ts
  [x] pi-codex-imagegen.ts
  ...
```

## Dependency versus activation

Ask, Codex Provider, GitHub Watch, Live Voice and Reactions use exact npm versions. The other nine members use `workspace:*`. Each file listed in `pi.extensions` forwards one public member export; Pi loads only enabled entries. Dependencies alone do not register extensions. Shepherdr discovers active Notes and Board integrations optionally; neither entry is required for agent orchestration.

## Install

Install individual packages by default, or register this aggregate once and select its entries in `pi config`. Use a completed installation workspace:

```sh
pi install ~/.pi/pi-Serraly/packages/pi-extensions
```

Registration changes apply at the next full Pi startup.

For isolated development, a source checkout can run the aggregate for one invocation. Build the workspace first:

```sh
bun install
bun run build
pi --no-extensions --no-skills -e ./packages/pi-extensions
```

## Migrate from individual packages

Do not register the aggregate and any of its members at the same time. Pi loads both sources, so tools, commands and listeners would be duplicated.

Prepare the separate installation workspace from Requirements before changing registrations.

1. Record the current sources with `pi list`.
2. Back up Pi settings and any package resource filters.
3. Remove all member registrations with `pi remove <source>`, preserving any member resource filters when selecting aggregate entries.
4. Install the aggregate once.
5. Restart Pi to load the aggregate.

Removing a registration does not delete member configuration or data such as `pi-shepherdr.json` or board archives.

Agent Comms owns Notes, History and Board. Its feature settings remain independent, so disabling Notes does not disable Board and vice versa. Disable `pi-agent-comms.ts` in `pi config` to omit both features.

To roll back, remove the aggregate and reinstall the desired member packages. Restore the backed-up settings if source paths changed.

## Development

The package manifest lists the forwarding entries in `extensions/`; no build step is needed. Run `bun run check -- --package pi-extensions` at the repository root for its type and format check.

MIT licensed; see [LICENSE](LICENSE). Member packages retain their own licenses and notices, with provenance recorded in the repository root `UPSTREAM.md`.
