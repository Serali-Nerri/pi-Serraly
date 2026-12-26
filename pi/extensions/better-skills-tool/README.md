# @thelya/pi-better-skills-tool

Use `$skill-name` to load a skill in your message or `/skill-mode` to pin it on a session branch. The model sees the skill catalog in the system prompt and uses `skills` to read instructions and references.

## Install

```sh
pi install npm:@thelya/pi-better-skills-tool
```

Requires Pi 1.12.0 and Node.js 24 or newer. Pi's built-in `codemode` works without Conversion. For Conversion's Code Mode, install `@thelya/pi-codex-conversion`. See [peerDependencies](package.json) for supported versions. If you use the [aggregate](../../bundles/extensions/README.md), do not register this package separately.

Better Skills uses all skills Pi loads, including those in `~/.agents/skills/`. `--no-skills` disables automatic discovery and configured skills. You can still load a skill with `--skill <path>`.

In the standard interactive Pi CLI, file changes under the automatic skill roots refresh the tool, mentions and picker. Project roots are watched only in trusted projects. Pi's selected skills take precedence over new names. A new visible name is announced once on the next turn of that branch, without changing the standing catalog or starting a turn. Hidden skills, edits and removals do not trigger announcements.

Pi loads standalone `.md` skills directly under its own skill roots, but only in subdirectories of `.agents/skills/`. The watcher follows that distinction. For standalone skills below a linked folder or an ancestor with `.gitignore`, `.ignore` or `.fdignore` inside `.agents/skills/`, use `/reload` so Pi applies the original discovery rules.

Use `/reload` to refresh the standing catalog, configured packages or explicit paths, or when filesystem notifications are unavailable. The watcher and notices stay off under `--no-skills` (`-ns`), in SDK sessions and with custom launchers.

## Mention skills

Type `$` at an editor token boundary, or press Tab after typing `$` and part of a name, to open completions. Select a skill and keep writing. You can mention more than one skill in a single message:

```text
Use $deslop and $control-cli to check the change.
```

Use exact lowercase names when typing mentions yourself. Mentions in fenced or inline code do not load skills. A skill loads once per message; mention it again to reload it on a later turn. When Pi is idle, an invocation adds a collapsed skill card; use `Ctrl+O` to expand it.

The slash menu no longer lists skill commands. If you type `/skill:name` yourself, Pi sends it as ordinary text without expanding the skill. Use `$name` instead.

While Pi is responding, Better Skills appends the skill context to your steering or follow-up message. Pi queues the text and skill context together, even in one-at-a-time mode.

## Skill mode

Run `/skill-mode` to open a searchable picker, `/skill-mode <name>` to pin a loaded skill directly, or `/skill-mode off` to turn it off. Both `$name` and `/skill-mode` accept skills marked `disable-model-invocation: true`. Both load the skill file's path and its body without frontmatter. If the skill has other files, `Skill files` lists their relative paths even when the body is empty.

The pinned instructions apply on every turn of the current session branch and survive compaction. Branches inherit the mode at their fork point, and changing it on one branch leaves other branches unchanged. The footer shows `mode: <name>` for the active mode and flags it if the skill is missing.

You don't need to mention the pinned skill with `$name`: Better Skills skips that duplicate and still loads any other skills you mention.

## Discover and read with the tool

When Pi selects the `skills` tool, the system prompt includes the first page of `skills()` in `<skills>`. The model can request a skill without listing skills first. Use `skills({})` to show the catalog again or `skills({ command: "read code-review" })` to read a skill.

The catalog follows the tools Pi selects for each request, including changes made in `before_agent_start`. If you exclude `skills`, Pi or Conversion controls the catalog. You can still mention and pin skills. If an extension replaces the entire system prompt, that extension controls whether the catalog and pinned instructions reach the model.

In Pi's built-in `codemode` and Conversion's Code Mode, pass a command string or omit the argument:

```js
await tools.skills("read code-review");
await tools.skills("read communication references/style.md");
await tools.skills("read code-review; read communication references/style.md");
await tools.skills("list code session");
await tools.skills();
```

Pi's built-in `codemode` also accepts `tools.skills({ command: "read code-review" })`.

The catalog groups nested skills in `~/.pi/agent/skills/` and `~/.agents/skills/` by the first directory below either root. Matching groups share one heading. Top-level skills have no category. Project skills appear under `session`.

Each page fits in 48 KiB, including the usage text and continuation command. To continue, pass the command at the end of the page, such as `--offset 49086`.

`disable-model-invocation: true` hides a skill from the catalog and `list`. The model can still read the skill or its references by exact name without a prior mention.

`read <name>` returns the instructions and package paths. If you request only Markdown references, the tool returns their contents and source paths without the skill body. A short reference name matches `references/` first, then other Markdown files in the same skill.

A standalone skill such as `helper.md` lists only its own path. To include references or other files, put the instructions in `helper/SKILL.md` and the files under `helper/`.

`read guide references/style.md` looks only in `guide`, even if another skill is named `references`. Name the other skill explicitly to read its files, as in `read guide communication/references/style.md`. Separate independent commands with `;`.

## Register the tool from another extension

If you register the tool yourself, pass `createSkillsTool({ getLoadedSkills })` a function that returns the skills Pi loaded for the current session. Update that list from `event.systemPromptOptions.skills` in `before_agent_start`, even when the list is empty. The default extension handles this for you.

See [UPSTREAM.md](../../../UPSTREAM.md#工作区包) for provenance and [CHANGELOG.local.md](CHANGELOG.local.md) for local behavior.
