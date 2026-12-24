# Local changes (baseline in repository root `UPSTREAM.md`, [upstream history](./CHANGELOG.md))

- **Packaging.** Publish as `@thelya/pi-roam-agent-comms` and package the shared source and PCC presentation contract with the plugin. Keep `howaboua.comms` and its document, tool and event names so existing Roam settings and conversations still resolve. Roam owns its own state and Swarm; terminal-only session, activation and receipt changes do not apply.
- **Manual compaction.** Keep `/compact` instructions in the handoff when Notes requests a new checkpoint. This lets the next turn see the instructions even if the checkpoint omits them.
