# Custom tool examples

Read when a user asks to configure one of these disabled examples. Do not enable an example merely because it exists.

| Example            | Use when                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `agents`           | The user wants persistent explorer or reviewer agents in Herdr panels                     |
| `browser`          | Legacy command-backed access to an existing CDP-enabled browser                           |
| `port_info`        | A process or listener needs identifying                                                   |
| `spawn_agent`      | The user wants an isolated one-shot explorer or reviewer                                  |
| `vent`             | Repeated workflow friction belongs in `VENT.md`                                           |
| `workflows_create` | The user confirms a repeatable repository procedure                                       |

An example consists of its top-level TOML definition and any companion directory. Keep that layout together when configuring it.

## Sensitive examples

`browser` controls an existing logged-in browser. `agents` affects other Pi sessions. Follow user intent and ask before consequential external actions.
