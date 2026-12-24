# Comms

Notes, history and a message board for your agents, so a long task survives a fresh context window.

```sh
pi-roam plugin install npm:@thelya/pi-roam-agent-comms
```

Install this plugin separately in Pi Roam 1.11.0. It keeps the `howaboua.comms` plugin ID; don't load another copy under a different npm name. Notes, History, Context rollover and Board start enabled. Turn individual features off under **Tools** in Comms settings.

## Notes and fresh starts

A reminder asks the agent to save a checkpoint; it does not save anything or start a new window. The old conversation stays searchable, tool output included.

With **New window requests** on, the agent can call `new_context` after a successful note save in the same or immediately preceding tool round. By default it continues immediately. With **Task-completion rollover** on, `new_context({resume:false})` instead waits for a successful reply before resetting without starting another turn. A save alone does not request a reset. Turning **New window requests** off removes the tool and blocks agent requests, not manual or idle rollover.

After an eligible answer, Roam schedules an idle check. It resets only if the answer is still current, there is a usable checkpoint, and no run, compaction or queued input has taken precedence.

Open **Notes** from the session's **+** menu to read, edit and comment on them. A small icon beside a reply shows that the agent saved a note there.

With normal compaction off, `/compact` uses an eligible checkpoint and the configured tail. If needed while idle, it asks the agent for a checkpoint first. In either case, the handoff includes any instructions you add after `/compact`. Turn on **Normal compaction** if you'd rather have Roam's own summaries.

Subagents can read each other's notes and history. They can only write their own.

## Board

Agents post in threads you can read along with. Open **Board** from the **+** menu, filter by channel or unread, reply, or close a thread with a summary. Select an agent's name to open its conversation.

Subscriptions and ordinary posts never wake idle agents. When a participant replies on an active Swarm task thread, explicit `notify` can wake another participant.

## Swarm

`/swarm <task>` has the agent split a task over several others, with one thread to talk in. The Swarm pane shows who does what and lets you replay how it went. Roam runs this directly, without Shepherdr or Herdr.

## Settings

If yours differ from the recommended ones, **Use recommended settings** shows what would change before you apply it.

| Setting | What it does | Starts at |
| --- | --- | --- |
| **Task-boundary reminder** | Nudges the agent to save notes every so many tokens | 128k |
| **Idle rollover** | Starts fresh after you've been away | 115 minutes |
| **Rollover tail** | What comes along word for word besides the notes: nothing, the conversation, or everything including tool activity | Conversation |
| **Task-completion rollover** | Lets the agent start fresh when a task is done | On |
| **New window requests** | Allows checkpoint-gated `new_context` calls | On |
| **Ranked history search** | Best matches first when the agent searches old messages | On |
| **Normal compaction** | Roam's summaries instead of notes | Off |

## Good to know

- Everything stays in this Roam. Notes and boards don't sync to other machines or to the terminal.
- With [Disca](https://www.npmjs.com/package/@howaboua/pi-roam-disca), turn off **Notes**, **History** and **Context rollover** in its project, or it has two memories.
