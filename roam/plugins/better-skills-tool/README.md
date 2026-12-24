# Skills

Browse enabled skills in the system prompt and read skill instructions or references on demand. Requires Pi Roam 1.11.0 and Node.js 26.15.1 or newer.

```sh
pi-roam plugin install npm:@thelya/pi-roam-better-skills-tool
```

## Choose skills

Type `$` to complete a skill name or `@` to browse all native mentions. Both insert Roam's skill mention. Roam checks permissions, expands the body on the conversation's working machine and uses `@name` when you convert the mention to text.

Use Roam's own skill settings to control Home and Project sources. Home includes `~/.config/pi/skills/` and `~/.agents/skills/`. Project includes `.pi/skills/` in the working folder and the `.agents/skills/` folders Roam finds up to the Git root. Roam resolves duplicate names after applying those switches, with project skills first. The plugin has no separate search paths.

Turn off **Use compact skill catalog** to remove the tool and leave the native prompt intact. Skill mentions are independent of this setting.

## Read skills

With the tool available, the prompt shows the same first page as an empty tool call. Top-level home skills are ungrouped. Nested home skills share categories by first folder, and project skills appear under `session`. The catalog follows Roam's native updates without a separate notification.

Pass a `command` string to the tool:

- `list` or `list session writing` lists visible skills.
- `read guide` returns instructions and file paths.
- `read guide references/style.md` reads only that file in `guide`. Use `read guide other/references/style.md` to target another skill or separate commands with `;`.
- Each page fits in 48 KiB. Use the continuation command printed at the end of a partial page, including `--offset`.

A standalone skill such as `helper.md` lists only its own path. To include references or other files, put the instructions in `helper/SKILL.md` and the files under `helper/`.

`disable-model-invocation: true` hides a skill from the catalog and lists, not from exact-name reads. Roam must still offer that skill to the conversation. You do not have to mention it first.

See [UPSTREAM.md](../../../UPSTREAM.md#工作区包) and [local differences](CHANGELOG.local.md).
