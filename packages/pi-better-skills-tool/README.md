# @thelya/pi-better-skills-tool

Progressive skill discovery for Pi. The model uses the `skills` tool to find and read skills on demand, without adding the catalog to every system prompt. Use `$skill-name` in your message to load a skill explicitly.

## Install

```sh
pi install npm:@thelya/pi-better-skills-tool
```

Requires Pi 1.10.0 and Node.js 24 or newer. For Code Mode and Notebook Mode, also install `@thelya/pi-codex-conversion` 5.3.0 or newer. If you use the [aggregate](../pi-extensions/README.md), do not register this package separately. Remove any legacy `codex-conversion-custom-tools/skills.toml` to avoid a duplicate `skills` tool.

## Mention skills

Type `$` at an editor token boundary, or press Tab after typing `$` and part of a name, to open completions. Select a skill and keep writing. You can mention more than one skill in a single message:

```text
Use $deslop and $control-cli to check the change.
```

Use exact lowercase names when typing mentions yourself. Mentions in fenced or inline code do not load skills. A skill loads once per message; mention it again to reload it on a later turn. This also works for skills marked `disable-model-invocation`. When Pi is idle, an invocation adds a collapsed skill card; use `Ctrl+O` to expand it.

The slash menu no longer lists skill commands. If you type `/skill:name` yourself, Pi sends it as ordinary text without expanding the skill. Use `$name` instead.

While Pi is responding, Better Skills appends the skill context to your steering or follow-up message. Pi queues the text and skill context together, even in one-at-a-time mode.

## Skill mode

Run `/skill-mode` to open a searchable picker, `/skill-mode <name>` to pin a loaded skill directly, or `/skill-mode off` to turn it off. Skill mode uses the same lookup as `$skill` mentions, including manual-only skills and the [`--no-skills` fallback](#discover-and-read-with-the-tool).

The pinned instructions apply on every turn of the current session branch and survive compaction. Branches inherit the mode at their fork point, and changing it on one branch leaves other branches unchanged. The footer shows `mode: <name>` for the active mode and flags it if the skill is missing.

You don't need to mention the pinned skill with `$name`: Better Skills skips that duplicate and still loads any other skills you mention.

## Discover and read with the tool

Call `skills` with `{}` for the catalog and syntax. Pass a `command` string for subsequent calls. In Code Mode or Notebook Mode, pass the command directly:

```js
await tools.skills();
await tools.skills("list code session");
await tools.skills("read code-review");
await tools.skills("read communication references/conversation");
await tools.skills("read communication conversation; read codebase-hygiene testing");
```

The catalog uses Pi's loaded skills, excluding manual-only skills and global `~/.agents/skills/`. User mentions can still use those global skills when Pi loads them. When Pi has no loaded skills (for example with `--no-skills`), Better Skills falls back to standard Pi skill directories and trusted project skill directories. Project-local skills take precedence in that fallback.

Reading a skill returns its instructions and package paths. Reading only Markdown references omits the skill body. Reference shorthand searches the selected skill's `references/` first, then other Markdown files in its package. Qualify ambiguous paths with the skill name. Separate independent commands with `;`. If a result exceeds 48 KiB, use the continuation command returned by the tool.

See [UPSTREAM.md](../../UPSTREAM.md#工作区包) for provenance and [CHANGELOG.local.md](CHANGELOG.local.md) for local behavior.
