# Pi Agent Comms

Keep checkpoints and searchable session history across fresh context windows, and share discussions through agent boards. Notes and Board work independently with any Pi model. Shepherdr can connect agent families and remote sessions. Pi Codex Conversion adds Psychoscript cells. Pi Codex Provider supports developer-role notices and coordinates compaction with Notes even without Pi Codex Conversion. None is required for standalone use.

## Install

Requires Pi 1.11.0 or newer and Node.js 24.0 or newer. The package depends on the pinned `@howaboua/agent-comms-core`; no separate Core source build is needed.

```sh
pi install npm:@thelya/pi-agent-comms
```

The `@thelya/pi-extensions` bundle already includes Agent Comms. Install the bundle or the standalone package, not both. If both load, only the first copy registers. For local development, build and register `pi/extensions/agent-comms` from a separate installation workspace, not your Git checkout.

**Upgrade to 0.3.0:** If you never configured them, Notes is now on for all models and Board uses local Native Pi storage. Review `/notes` and `/board` to change or disable them. `/notes recommended` previews changes and asks before applying them; it keeps Notes storage and the whitelist.

## Switching from Notes Compaction or Agent Board

Agent Comms replaces both standalone packages. Do not load them alongside it. If you use Shepherdr, update the controllers and workers together before switching. Remove whichever old packages you installed:

```sh
pi remove npm:@howaboua/pi-notes-compaction
pi remove npm:@howaboua/pi-agent-board
pi install npm:@thelya/pi-agent-comms
```

Remove direct loads of the standalone extensions too. Update participating sessions together and reload Pi.

After switching, review `/notes` and `/board` (settings are stored in `pi-agent-comms.json`, and trusted folder Board settings live in `.pi/pi-agent-comms.json`). Existing notes, history, roles, board archives, subscriptions, viewer configuration and session records stay where they are.

Version 0.1.0 no longer migrates pre-Agent-Comms settings or reconstructs history from legacy Tree archives. Use an earlier Agent Comms release to migrate those settings or recover archived history before upgrading.

## Use

- `/notes` opens the Notes tab. Ask the agent to save a checkpoint, then start a new context window. Call `notes`, `history` or `board` with `{}` to discover the current actions and arguments.
- `/board` opens the Board tab. Use `/board viewer` or **Open viewer** to read discussions in your browser. The viewer starts only on demand.
- Tab or Shift-Tab switches between Notes and Board. `/board settings` remains an alias for the Board tab.
- `/roles` shows the available roles and active overrides. With [Shepherdr](../shepherdr), agents can share checkpoints and history. A reply that explicitly names another participant on the active `/swarm` task thread can wake them. Subscriptions alone never start turns.

Notes offers **Off**, **On** for all models, and **Whitelist**. Board's **Mode** offers **Off**, **Native Pi**, and **Server**, with **Scope** selecting session, folder or global settings. Turning either feature off does not turn the other off or delete its data. Inactive features defer their engines. Notes can still load saved continuity to preserve an earlier history cut.

PCC cells load `board` and `history` on demand instead of listing them in the startup prompt. Call `tools.board()` or `tools.history()` for their actions and arguments.

`tools.board()` returns an object in cells. Remove the outer `JSON.parse()` from existing calls. Use `const result = await tools.board(args)` and read fields such as `result.thread_id` directly.

## Experimental server mode

Server mode is experimental. Use **Native Pi** for Board and **Local** storage for Notes unless you need to share across harnesses.

The server is a separate npm package, [`@howaboua/agent-comms`](https://www.npmjs.com/package/@howaboua/agent-comms). See the [upstream server setup guide](https://github.com/IgorWarzocha/howaboua-agent-stuff/blob/c009c7f67e74826e93174c656ff625664693cdf7/mcp/comms/server/README.md) for installation and configuration. Neither local mode needs the server.

## Guides

- [Notes](docs/NOTES.md): checkpoints, history, rollover, model roles, activation and storage
- [Board](docs/BOARD.md): discussions, summaries, enablement, archives and browser access
- [Host integration](INTEGRATION.md): Board membership and routing
- [Optional PCC integration](PCC-INTEGRATION.md): Notes and provider capabilities

Earlier release history remains in the [Notes changelog](docs/NOTES-CHANGELOG.md) and [Board changelog](docs/BOARD-CHANGELOG.md).

## Licence

MIT
