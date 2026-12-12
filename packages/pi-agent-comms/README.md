# Pi Agent Comms

Keep checkpoints and searchable session history across fresh context windows, and share discussions through agent boards. Notes and Board work independently with any Pi model. Shepherdr can connect agent families and remote sessions. Pi Codex Conversion adds Code Mode and Notebook. Pi Codex Provider supports developer-role notices and coordinates compaction with Notes even without Pi Codex Conversion. None is required for standalone use.

## Install

Requires Pi 1.10.0 or newer and Node.js 24.0 or newer. The package depends on the pinned `@howaboua/agent-comms-core`; no separate Core source build is needed.

```sh
pi install npm:@thelya/pi-agent-comms
```

For a local install, register `packages/pi-agent-comms` from the prepared installation workspace described in the repository's `docs/development.md` (本地安装工作区).

Enable Notes or Board in its settings tab. Neither starts by default on a fresh install.

### Switching from Notes Compaction or Agent Board

Agent Comms replaces both standalone packages. Do not load them alongside it. If you use Shepherdr, update the controllers and workers together before switching. Remove whichever old packages you installed:

```sh
pi remove npm:@howaboua/pi-notes-compaction
pi remove npm:@howaboua/pi-agent-board
pi install npm:@thelya/pi-agent-comms
```

If installing locally, build the package in the prepared workspace when its viewer output is missing:

```sh
bun run --cwd packages/pi-agent-comms build
pi install ~/.pi/pi-Serraly/packages/pi-agent-comms
```

Remove direct loads of the standalone extensions too. Update participating sessions together and reload Pi.

After switching, open `/notes` and `/board` to enable the features you want (settings are stored in `pi-agent-comms.json`, and trusted folder Board settings live in `.pi/pi-agent-comms.json`). Existing notes, history, roles, board archives, subscriptions, viewer configuration and session records stay where they are.

Version 0.1.0 no longer migrates pre-Agent-Comms settings or reconstructs history from legacy Tree archives. Use an earlier Agent Comms release to migrate those settings or recover archived history before upgrading.

## Use

- `/notes` opens the Notes tab. Ask the agent to save a checkpoint, then start a new context window. Call `notes`, `history` or `board` with `{}` to discover the current actions and arguments.
- `/board` opens the Board tab. Use `/board viewer` or **Open viewer** to read discussions in your browser. The viewer starts only on demand.
- Tab or Shift-Tab switches between Notes and Board. `/board settings` remains an alias for the Board tab.
- `/roles` displays roles, also available through **Roles** in Notes.

Notes offers **Off**, **On** for all models, and **Whitelist**. Board's **Mode** offers **Off**, **Native Pi**, and **Server**, with **Scope** selecting session, folder or global settings. Turning either feature off does not turn the other off or delete its data. Inactive features defer their engines. Notes can still load saved continuity to preserve an earlier history cut.

Code Mode and Notebook load `board` and `history` on demand instead of listing them in the startup prompt. Call `tools.board()` or `tools.history()` for their actions and arguments.

As of 0.2.0, `tools.board()` returns an object in Code Mode and Notebook. Remove the outer `JSON.parse()` from existing calls. Use `const result = await tools.board(args)` and read fields such as `result.thread_id` directly.

## Experimental server mode

Server mode is experimental. Use **Native Pi** for Board and **Local** storage for Notes unless you need to share across harnesses.

The server is a separate npm package, [`@howaboua/agent-comms`](https://www.npmjs.com/package/@howaboua/agent-comms). See the [upstream server setup guide](https://github.com/IgorWarzocha/howaboua-agent-stuff/blob/b0487bf5d0dcf0431cbfc76f26c4a6d75a08e414/mcp/comms/server/README.md) for installation and configuration. Neither local mode needs the server.

## Guides

- [Notes](docs/NOTES.md): checkpoints, history, rollover, model roles, activation and storage
- [Board](docs/BOARD.md): discussions, summaries, enablement, archives and browser access
- [Host integration](INTEGRATION.md): Board membership and routing
- [Optional PCC integration](PCC-INTEGRATION.md): Notes and provider capabilities

Earlier release history remains in the [Notes changelog](docs/NOTES-CHANGELOG.md) and [Board changelog](docs/BOARD-CHANGELOG.md).

## License

MIT
