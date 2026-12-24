# @thelya/pi-shepherdr

One agent in charge, as many workers as you need, each in its own [Herdr](https://herdr.dev) terminal where you can watch, talk to them or take over.

## Install

```bash
pi install npm:@thelya/pi-shepherdr
```

For local installation, register `pi/extensions/shepherdr` from the separate installation workspace described in the repository's `docs/development.md`. Do not also load the aggregate bundle.

Use Pi 1.11.0+, Node.js 24+ and Herdr Core 0.1.21+ on the controller and every target. Run Pi in a Core terminal, through `hc` or a connected Herdr app. Delegation, supervision, messages, focus and orchestration work without Agent Comms or Pi Codex Conversion.

## Use

Ask for it: "have an explorer look into this", "get this reviewed", "split this over three workers". The agent starts them, carries on and hears when one is done, stuck or failed. It can also wait for the answer when it needs it first.

Workers are ordinary Pi sessions. Type in their terminal and they listen to you too. When their boss quits, they quit, unless they were started to outlive it. A closed worker can be picked up again where it stopped.

- `/herdr` opens the control panel: settings, machines and their status.
- `/herdr close-idle` closes this session's workers that have nothing to do.
- `/swarm <task>` has several workers talk to each other in one thread.
- `/mode <name>` switches the current model, Pi defaults, worker profiles and Agent Comms roles. It does not change already-running workers.

With `@thelya/pi-codex-conversion` 6.1.0+, `agents` is available in cells too.

## Profiles

You start with three:

- `general` implements a task and delegates further only when you authorised it
- `explorer` investigates without changing anything
- `reviewer` reviews a change without editing it. The agent waits for its answer

All three use `openai-codex/gpt-6.3-astra` with `low` thinking. Change that if you use another provider.

They're yours to edit, in `~/.pi/agent/shepherdr/profiles/<name>/`. Add a folder to make a new kind of agent, or delete one to get rid of it. Updates never overwrite them.

```json
{
	"description": "Read-only dependency review",
	"model": "provider/model",
	"thinking": "high",
	"prompt": "prompt.md",
	"accepts": ["base"],
	"pi_args": []
}
```

- `blocking`: `true` always waits for the answer, `false` never does. Leave it out and the agent decides.
- `share_context`: `false` keeps this profile's notes and history to itself.
- `prepare`: a module that writes the worker's first message, such as the bundled reviewer's.

For local reviews, an explicit `base` wins. The bundled reviewer uses the last fetched upstream only if the automatically selected base branch is strictly behind it. It never fetches or updates branches.

## Model modes

Define global model presets in `~/.pi/agent/shepherdr/modes.json` and switch with `/mode [name|off|status]` or the **Model mode** setting in `/herdr`.

```json
{
  "providers": { "alt": "provider-id" },
  "modes": {
    "uniform": { "description": "One model everywhere", "all": "provider/model:low" },
    "split": {
      "main": "provider/model:low",
      "profiles": { "reviewer": "$alt/model-b:high", "*": "$alt/model-a:high" },
      "roles": { "orchestrator": "$alt/model-b:high", "*": "provider/model:low" }
    }
  }
}
```

Targets accept `"provider/model:reasoning"` strings or `{ provider, model, reasoning, contextWindow? }` objects, with optional `$alias` provider variables (overridable per switch via `/mode <name> alias=provider`) and `"*"` wildcards. Active selection is stored in `~/.pi/agent/shepherdr/active-mode.json` and overlays profiles and Agent Comms roles (when loaded) at runtime without mutating `profile.json` or `model-roles.json`.

A `main` or `all` target also updates the default provider, model and thinking level in Pi's global `settings.json`. `/mode status` shows the effective mappings. `/mode off` removes the profile and role overrides; it does not restore the previous session model or defaults.

## Notes and Board

Install `@thelya/pi-agent-comms` 0.3.0+ in each participating Pi session and reload. New installs enable local Board, Notes and subagent sharing by default. Check `/board` and `/notes` if you have existing settings.

- **Board** lets workers discuss things in threads. New workers join by themselves.
- **Share subagent context** in `/notes` lets workers read each other's notes and history. New workers follow the setting.
- An agent you started yourself can join later. Ask for it to be attached.

### Swarms

Run `/swarm <task>` in the saved, idle owner session with native Board on (`/board on`). Your agent divides the work and adds workers to one Board thread. Only an explicit `notify` from a participant in that thread can wake another participant. Subscribing alone never starts a turn. Closing the thread or `/swarm stop` ends wake-ups without stopping running agents.

`/swarm` without a task opens the board:

| Key | |
| --- | --- |
| **Tab** | Switch between posts, message and members |
| **↑ ↓**, **Enter**, **Space** | Select, open details, expand a post |
| **p**, **f**, **z** | Filter by member, follow new posts, zoom |
| **o** | See what a worker is doing |
| **m** | Message a worker directly |
| **g** | Look at a worker's terminal, in the Herdr app |
| **Esc** | Back to the chat. The swarm goes on |

## Other machines

Open `/herdr` → **Connections** and add a machine by its SSH name. It needs Node.js, Herdr Core and Shepherdr too. After that, ask for a worker "on" that machine.

If a machine drops, open **Status** and choose **Refresh and reconnect**. If it wants a login, run `hc machine login <name>`.

## Let agents run slash commands

An agent can read its own terminal or queue one slash command with `send` and `message` for the end of a turn. It cannot quit itself; aborting the turn drops the queued command.

On another session an agent can use Pi's own commands, such as `/reload`, `/model` or `/compact`. For another session's extension commands you have to say yes first. **Settings → Agent commands** shows the file, normally `~/.pi/agent/pi-shepherdr.json`:

```json
{
	"extensionCommands": {
		"my-command": "Run my custom extension action"
	}
}
```

A project can't grant this.

## Read more

- [The agents tool in detail](./docs/agents-tool.md)
- [Building on Shepherdr](./docs/integration.md)

<details>
<summary>Coming from the older Herdr TUI?</summary>

Shepherdr requires Core. It does not support the legacy Herdr TUI.

Update and restart controllers and workers together. The older Herdr backend, SSH bridge, machine catalogue and legacy environment overrides are no longer used. Existing Herdr TUI sessions cannot migrate to Core. Start fresh Core terminals and configure remote machines with `hc machine add` on the host running Pi.

When switching from the older TUI or another Core namespace, explicitly select the agents you want to watch again. Saved addresses from the previous namespace are not transferable.

</details>

## Licence

MIT
