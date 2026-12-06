# Pi Reactions

Requires Pi 1.8.0 or newer; Pi Codex Conversion 5.2.0 or newer and Agent Comms are optional. Mouse interaction requires fullscreen mode.

Register this package from a [prepared installation workspace](../../docs/development.md#本地安装工作区) with `pi install ~/.pi/pi-Serraly/packages/pi-reactions`, or enable its entry in the optional [pi-extensions](../pi-extensions/README.md) aggregate. Don't register both.

Click 🫥 below a finished reply to open its reaction picker. Select the same emoji again to remove it.

| Reaction | Meaning                                                  |
| -------- | -------------------------------------------------------- |
| 👍       | OK                                                       |
| 👎       | Reconsider                                               |
| ⬆️       | Push to the existing remote branch, not merge or release |
| 🔍       | Verify the claim or run the check discussed              |

By default, Pi sends reactions as separate context on your next ordinary prompt without changing what you typed. Commands and messages queued during a run leave them pending. Reactions don't interrupt a turn or approve pending tool calls.

## Custom reactions

On first load, Pi Reactions creates `reactions.json` in your Pi agent directory (normally `~/.pi/agent`) with the four defaults. It won't overwrite your edits. Change, add, remove or reorder entries, then run `/reload`.

```json
[
  { "id": "ship", "icon": "🚀", "label": "Ship it" },
  {
    "id": "simplify",
    "icon": "✂️",
    "label": "Simplify",
    "startTurn": true,
    "shortcut": "alt+shift+v"
  }
]
```

Use unique IDs and icons. Each icon is one visible glyph. The label goes in the note sent to the agent. Keep an entry's ID when reordering or restyling it. Use a new ID if its meaning changes. An empty list (`[]`) disables reactions without recreating the defaults.

Set `"startTurn": true` on a reaction to send it immediately and start a turn when Pi is idle. Removing a reaction does not start a turn.

Set `"shortcut"` on a reaction to toggle it on the latest finished reply. Shortcuts respect `startTurn` and none are assigned by default. Use a Pi chord with `ctrl`, `alt` or `super`, or a function key from F1 to F12. Pick a key that Pi and your other extensions aren't using.

To try it from the checkout, run `pi -e ./packages/pi-reactions/src/index.ts`.
