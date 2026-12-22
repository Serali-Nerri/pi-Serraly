# Local changes

Active differences from upstream `@howaboua/pi-better-skills-tool@0.0.19`; see the [pinned baseline](../../UPSTREAM.md#源码基线).

- Resolve the optional Code Mode and Notebook Mode adapter through the workspace's public `@thelya/pi-codex-conversion/code-mode` export. Keep the upstream registration key so duplicate loads share one owner.
- Use the full set of skills Pi supplies, including `~/.agents/skills/`, so that `--no-skills` and explicit `--skill` paths apply to mentions, skill mode, and the tool. Require `getLoadedSkills` in `createSkillsTool` so a missing source cannot silently disable reads.
- Put the first `skills()` page in `<skills>` so the model can read a skill without a discovery call. Select the catalog at render time so tool changes apply to the same request. Use structured sections only to avoid deleting instructions in a full prompt override.
- Accept command strings through Pi's `prepareArguments` so the catalog examples work in native `codemode` without losing object calls. Conversion's TS Notebook uses `tools.skills()` to list skills instead of advertising empty-call discovery.
- Hide `disable-model-invocation` skills from listings but allow exact reads so the model can follow their references. Keep `references/` local and require an explicit target for cross-skill reads so an unrelated skill cannot supply a missing file.
- Use `$skill` completion and multi-skill delivery for user input. Include relative package files even without a body so skills with only references remain usable. Show idle invocations as skill cards. Attach streaming invocations to the queued user message so Pi processes them together.
- Add `/skill-mode` to pin any loaded skill on a session branch across turns and compaction, with a picker, footer status, and deduplication against mentions.
- Filter skill commands from the slash menu and forward typed `/skill:` text unchanged so `$name` is the only mention syntax.
