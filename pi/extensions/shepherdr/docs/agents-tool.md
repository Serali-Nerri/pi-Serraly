# The agents tool in detail

Agents get this from the tool itself by calling `agents` with `{}`. Read it when you want to know exactly what happens, or build on it.

## Agent calls

Call `agents` with `{}` to see available actions, fields and profiles. In Code Mode, use `await tools.agents({})`. To run an action, send one object with `action` and its fields.

| Action    | Result                                                              |
| --------- | ------------------------------------------------------------------- |
| `list`    | Profiles, machines and matching Pi agents                           |
| `find`    | Agents matching a query or status                                   |
| `focus`   | Switch to a running Pi session without assigning work               |
| `spawn`   | Spawn a profiled Pi agent and send its initial task                 |
| `send`    | Deliver a `message` or delegate a supervised `task`                 |
| `sharing` | Attach or detach Notes and Board sharing for an existing idle agent |
| `read`    | Read the latest assistant reply or bounded terminal output          |
| `reply`   | Deliver an opaque reply to a worker's extension                     |
| `watch`   | Turn automatic reports on or off with `enabled`                     |

`spawn` and `send` with a `task` report completion and blockers automatically. By default they return on submission; `wait: false` makes that explicit for `send` with a `task`. To wait for the result, use `wait: true` with a `task`, or `blocking: true` with `spawn`. A spawn profile's `blocking` setting overrides the call.

Blocking calls can run in parallel. In Code Mode, use `await Promise.allSettled([...])` to start independent calls together and wait for every result, including failures. Keep blocking enabled when the controller must wait, such as for parallel reviews. Consecutive `await` calls still run one after another; `Promise.all` can exit early on failure.

Nonblocking extension messages notify the controller once; blocking messages arrive with the worker's blocked result. Both remain visible in `read` and later task reports until the producer closes them. Each replyable message includes a ready `reply` call with its machine, target, extension and message ID. Fill in the extension's reply template. `send` does not resolve an extension message.

`reply` returns the extension's receipt after semantic delivery without waiting for resumed work. Shepherdr forwards strings unchanged. The producing extension owns their meaning, validation and retries.

Use `message` for peer messages and work updates without adding supervision. Use `task` to delegate or redirect supervised work. Supply exactly one. A task update leaves an existing waiter intact. Close finished workers silently instead of waking them with completion acknowledgements or shutdown notices.

When a parent uses `send` for a closed worker it owns, Shepherdr reopens that worker's saved Pi session before delivery. Use its session reference, previous terminal target or saved routing name. The result reports `resumed: true` and the current target. Resumed workers keep automatic reports unless disabled. A later `watch` with `enabled: true` clears that saved opt-out; sending a `task` restores live reporting for the task without clearing the saved opt-out for future resumptions. This applies only to children recorded in the parent's selected session branch, not arbitrary peers or attachments. The saved session and its original machine must remain accessible. `/quit` never reopens a closed worker.

Delegation and `watch` with `enabled: true` keep reporting subsequent work until `watch` with `enabled: false` or terminal closure. Turning off reports does not cancel the worker's task.

Every `spawn` needs an `agent_type` and a concise `label`. The label names the Pi session. The routing `name` remains optional and is derived from the label when omitted.

Cancelling a blocking call does not kill its worker. The waiter detaches and the eventual result returns through normal asynchronous delivery.

After Pi compaction or Notes context rollover, the controller receives its supervised agents' exact machine and target, submitted tasks and follow-up instructions, and last observed status, including settled and blocked workers. Read a target for its reply or pending extension messages. This reminder does not start a turn or bypass normal turn preparation.

Prompts sent through `agents` identify peer messages versus delegated tasks and include the sender's host and session identity. Core reports use terminal addresses and include app location IDs when available. These are runtime locations, not the desktop window showing a terminal.

Messages sent through `agents` bypass the receiving Pi editor, preserving unsent drafts. Update and restart Shepherdr on receiving agents as well as controllers. If a receiver is unavailable, delivery fails without pasting into its terminal.

To read your own session, pass its terminal address to `read`. To run a local command, use `send` with that address and a slash `message`, not `task`. Only one command may be pending. The command runs after settlement unless the turn was aborted, and `/quit` is not available on self. `commands: true` without a target lists local commands.

Messages beginning with `/` use the target Pi session's command, skill and prompt-template expansion, with sender attribution kept out of the arguments. Skills and templates retain normal task waiting. Prompt templates remain supported, but you must tell your agent which templates exist separately. When Pi Codex Conversion is installed, update and reload it too.


## Attach existing agents

Use `sharing` before delegating when an independently started agent needs shared notes, history or Board membership:

```js
await tools.agents({
	action: "sharing",
	target: "<target from find>",
	operation: "attach",
	scope: "both",
});
```

Choose `scope: "context"`, `"board"` or `"both"`. Context shares notes and history through aliases without changing either session's original context identity or moving its notes. The returned `agent` is the target's Pi session reference. Pass it as `history`'s `agent` or use it in `<agent>/notes/<path>` for notes. Each agent's relative note paths remain its own. The target receives its controller reference without starting a turn.

Context attachment requires active Notes in both sessions through Agent Comms. Each owner keeps its original identity and notes. Context attachment does not depend on the controller's spawn-sharing setting. If attachment changes context access during an exec cell, start a new cell before using notes or history.

Board attachment requires Agent Comms loaded with Board enabled in both sessions. It joins the controller's enabled board. Use the returned `agent` for subscriptions and notifications. The target's previous board archive stays untouched. If the folders differ, that archive remains in its original folder rather than becoming part of the controller's archive. Board-only attachment works without Notes or Codex Conversion.

The target must be idle and both Pi sessions must be saved. Existing shared-context members and controllers with context children cannot be context targets. Existing board members and roots with board children cannot switch boards. A target supports one controller and one fixed set of attachment choices. Attachment starts no task or watch. `send` never attaches implicitly.

Attachments survive resume, not forks. Saved checkpoints remain readable without the owning Pi process when its saved session and machine are accessible. Writes and live history access need the owner. After an interrupted attachment, resume the original sessions and retry the same target and choices. Retries reuse the original aliases and membership.

To detach, use `sharing` with `operation: "detach"`, the same target and the scope you want to leave. The other membership is unchanged. Context detach retains captured counterpart checkpoints under the existing aliases, read-only. Counterpart history and writes stop at detach. Native identities remain unchanged. Board detach restores the target's previous board without deleting either archive. Board members with children cannot detach. Reattachment is unsupported.

If an attached owner closes, local note reads use its latest saved checkpoints when the source machine and session file remain reachable. Otherwise they return the timestamped attachment snapshot, marked stale with the access failure. This never writes to the owner's session. An incomplete detach fails with a retry instruction rather than claiming success.


## Shared notes and history

With a compatible Pi Codex Provider or Pi Codex Conversion on both ends, Shepherdr marks fresh spawned workers before their first task with their immediate parent's native Pi session ID and `subagentKind: "collab_spawn"`. Workers also inherit the parent's effective cache routing identity, including nested and remote spawns. Each worker keeps its own native session, sockets and history. Cache routing works with shared notes disabled and does not grant access to notes or copy the parent's transcript. Only matching prompt prefixes can benefit. Resume preserves the relationship; forks and profiles selecting existing sessions do not acquire it. The public service contract for orchestrators is `@howaboua/pi-codex-wire/agent-relationship`. Shepherdr owns transport, not a separate public relationship RPC API.

Enable Agent Comms Notes in every participating session. Then enable **Share subagent context** under `/notes` in the controller. New installs start with it on. Shared `spawn` gives each child a unique context identity before its first turn; the returned `agent` identifies its notes and history. Nested spawns stay in the same family. Turning sharing off affects new spawns only. Existing identity survives resume.

Set `"share_context": false` in a profile to keep its new workers' notes and history independent even when controller sharing is enabled. Omission or `true` follows the controller setting, never turns sharing on itself. This separates context, not filesystem permissions or information included in the task.

Pi creates each worker session normally. The worker records its shared identity before Shepherdr delivers the first task; no pre-created session file or launch override is needed.

Shared local checkpoints remain readable after workers or intermediate controllers close. Notes verifies saved family membership and reads the selected session branch. Saved reads require the Agent Comms public reader installed alongside Shepherdr on the controller. Cross-machine reads need a Core connection and access to the saved session, not a running Pi owner. Updated Agent Comms supports transferring large saved history in bounded chunks. Older sessions without a saved parent location can find family checkpoints across connected machines through their Notes index or standard Pi session directory. Writes still need the owning session. If remote reads stop after a disconnect, select **Refresh and reconnect** in the controller Pi session's `/herdr` panel under **Status**.

Shepherdr works without Notes or PCC. A target without active Notes sharing still starts independently with a warning. Invalid bindings fail before task delivery. For an existing session, attach sharing before sending the task.


## Remote machines and lifetimes

Workers start as background Core terminals by default. Use `placement: "new_workspace"` for a new app workspace, or `placement: "new_tab"` with a `workspace` ID advertised by a live terminal on the target Core. A connected Herdr app adopts these terminals. Pane placement is no longer supported. Focus requires a Herdr app window running on the target Core's machine and connected to that Core.

Ordinary workers end when their parent's program exits. Active remote connections also verify Core's parent links and close ordinary children when Core misses cross-machine cleanup. Detached workers remain independent. Restoring a Pi session preserves its saved worker identity. `/root` follows saved spawn ancestry, not shared Notes or Board membership. Workers without saved ancestry can still spawn. Use an exact session reference in place of `/root`.

For remote Core workers, add machines with `hc machine add` and install Node.js, Herdr Core and Shepherdr on each target. Delegation, supervision, shared context and boards work across those machines.

Core reconnects remote machines using their existing SSH configuration. Once `hc machine ls` reports a machine connected, the next `agents` call that explicitly selects it can reattach Shepherdr without opening the panel. Shepherdr does not replay interrupted actions. If Core reports `needs_login`, run `hc machine login <name>` in a terminal on the controller host before retrying.

In the controller Pi session, type `/herdr`, open **Status**, and select **Refresh and reconnect** to refresh the catalogue or restore monitoring without waiting for a tool call. This leaves working connections in place. Removing a machine stops its watches without stopping its agents.

Omit `machine` or use `local` for this host. Omit it from `list` and `find` to search all machines without waiting for disconnected ones. Use the `id` or exact `label` from `list` to select a machine. If a label is ambiguous, use its ID. SSH targets and aliases are not selectors. Select **Refresh and reconnect** after renaming a remote machine. Watches and saved routes retain its stable ID.

Remote file watches, Notes, shared-context calls and peer messages use a private Core-owned helper, started lazily and kept alive over a flow-controlled terminal attachment. Shepherdr does not install SSH bridge files or poll through `machine.exec`. Voice focus uses a separate private helper so large Notes transfers do not block its channel. Monitoring uses each Core's own snapshot rather than treating a missing machine in an aggregate terminal list as closed agents.

The same connection supervises native remote-parent lifetimes while active. A brief closing grace makes a best-effort check for Pi exiting. No separate background service is installed. A disconnected or unreachable parent is not treated as dead. Only a denied initial parent read is retried (up to five attempts within two seconds). Persistent or other failures leave existing agents available and warn while connected. A successful recovery is reported once. Reconnect the parent Core or close its children explicitly. Closing checks have no persistent warning report. This does not guarantee cleanup after an OS failure or a prolonged Pi shutdown.
