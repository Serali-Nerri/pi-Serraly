# @thelya/pi-extensions

Install the 18 terminal extensions below as one optional Pi package. Each has an independent switch in `pi config`. Register either the bundle or its members, never both. The skills-only `@thelya/pi-pstack`, Pi MCP, Codex Web Run and all Pi Roam plugins are separate installs.

## Requirements

- Pi 1.12.0 or newer, Node.js 24 or newer.
- Agent orchestration needs [Herdr](../../extensions/shepherdr/README.md#install). GitHub watches need [authenticated `gh`](../../extensions/github-watch/README.md#install).
- Google Interactions needs a Google AI Studio key or `/login google-ai-ultra`. Imagegen uses Codex OAuth or OpenAI API billing independently of your chat model.
- Audiogen requires a paid ChatGPT account signed in via Codex OAuth (`/login openai-codex` or Codex Provider). It saves WAV files and matching `.dat` files for continuation in `.pi/openai-codex-audio/` by default.

## Included packages

| Package (load order) | What the aggregate activates |
| --- | --- |
| `@thelya/pi-codex-conversion` | Cells, PCC Notebook, tool cards, patches, `view_media` and `/persistent`. |
| `@howaboua/pi-codex-provider` | Codex transport, encrypted compaction, OpenAI controls and quota tracking. |
| `@howaboua/pi-google-interactions-provider-beta` | Gemini Interactions and `/google-usage`. For supported models `attach_media` replaces PCC media inspection. |
| `@howaboua/pi-live-voice` | Realtime voice, dictation and optional LAN controls. |
| `@thelya/pi-better-skills-tool` | The on-demand `skills` tool and `$skill` mentions. |
| `@thelya/pi-agent-comms` | Notes, History, Board, context windows and the read-only Board viewer. |
| `@howaboua/pi-subdir-agents` | Nested `AGENTS.md` instructions as the agent explores a directory. |
| `@howaboua/pi-ask` | Interactive questions, review triage and human handoff. |
| `@howaboua/pi-codex-imagegen` | Image generation and editing. |
| `@howaboua/pi-codex-audiogen` | Generate and extend audio, search and preview voices with `audiogen`. |
| `@thelya/pi-auto-trees` | The `/marker`, prime and `/end` session workflow. |
| `@thelya/pi-shepherdr` | Herdr multi-agent orchestration and `/swarm`. |
| `@thelya/pi-github-watch` | Opt-in issue, PR and Actions notifications in the current session. |
| `@howaboua/pi-reactions` | Feedback buttons. By default, Push and Verify start a turn when idle. |
| `@thelya/pi-ui` | Thinking, footer, completion timing, sticky messages and opt-in session naming. |
| `@thelya/pi-session-recap` | Manual and idle session recaps. |
| `@thelya/pi-schedule` | Same-session timers, cron notifications and task management. |
| `@howaboua/pi-suggestions` | Editable next-message drafts and `/suggestions`. |

**Defaults that affect usage:** Suggestions and idle Recap can make extra model requests. Suggestions is on by default and follows the current model. A prediction can replay the previous request including tool results, even with a fixed model matching the current provider and model. Disable it in `/suggestions`. Codex Provider can redeem expiring Reset Credits 15 minutes before expiry while Pi runs; change that in `/openai-codex`.

## Dependency versus activation

Nine local members use `workspace:*` in source and exact versions in the published package. The nine `@howaboua/*` members are pinned npm releases. An optional npm alias resolves upstream consumers of PCC’s public API to `@thelya/pi-codex-conversion` without registering a second extension. Native update notices cover registered packages, not each dependency.

The manifest lists one public forwarding entry per member under `extensions/`. All start enabled. Suggestions comes last so UI timing and other `agent_settled` writes happen before it snapshots the session. Keep that order for individual registrations too. A later asynchronous write, such as an automatic title, can still cancel a draft.

## Install

Install individual packages by default, or register this aggregate once and select its entries in `pi config`:

```sh
pi install npm:@thelya/pi-extensions
```

For a local install, register `pi/bundles/extensions` from the prepared installation workspace described in the repository's `docs/development.md` (本地安装工作区). Pi loads local packages in place without installing dependencies or building outputs. Registration changes apply at the next full Pi startup.

For isolated development, a source checkout can run the aggregate for one invocation. Build the workspace first:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
pi --no-extensions --no-skills -e ./pi/bundles/extensions
```

## Migrate from individual packages

Do not register the aggregate and any of its members at the same time. Pi loads both sources, so tools, commands and listeners would be duplicated.

1. Record the current sources with `pi list`.
2. Back up Pi settings and any package resource filters.
3. Remove all member registrations with `pi remove <source>`, preserving any member resource filters when selecting aggregate entries.
4. Install the aggregate once.
5. Restart Pi to load the aggregate.

Removing a registration does not delete member configuration or data such as `pi-shepherdr.json` or board archives.

Agent Comms owns Notes, History and Board. Its feature settings remain independent, so disabling Notes does not disable Board and vice versa. Disable `pi-agent-comms.ts` in `pi config` to omit both features.

To roll back, remove the aggregate and reinstall the desired member packages. Restore the backed-up settings if source paths changed.

## Development

The forwarding entries need no compilation. Build the workspace dependencies first. Run `bun run check -- --package pi-extensions` at the repository root for its type and format check.

MIT licensed; see [LICENSE](LICENSE). Member packages retain their own licenses and notices, with provenance recorded in the repository root `UPSTREAM.md`.
