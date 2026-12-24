# Local changes

Active differences from upstream `@howaboua/pi-roam-better-skills-tool@0.1.0`; see [UPSTREAM.md](../../../UPSTREAM.md#工作区包).

- Render a compact first page directly in Roam's native skill section so the model can read applicable instructions without an initial tool call. Preserve the native section when the tool cannot serve it.
- Use Roam's own lists, source switches and precedence so prompt and tool follow the conversation's working machine. Remove separate root settings, per-turn scans and extra change notices. Migrate the enabled setting without carrying over obsolete paths.
- Resolve the working machine's canonical home path so a symlinked home keeps user skills in their original categories.
- Send `$` completions through the native skill mention type so both `$` and `@` use the same permission checks and expansion. Resolve exact reads of unlisted skills through that type, without listing them in errors.
- Share grouping, ordering, pagination and reference lookup with Pi TUI. Keep `references/` local to the selected skill and support skills with an empty body so a missing reference never silently resolves to another package.
- Inventory only `SKILL.md` packages. A standalone skill has no private directory, so listing or reading its siblings would expose unrelated files.
