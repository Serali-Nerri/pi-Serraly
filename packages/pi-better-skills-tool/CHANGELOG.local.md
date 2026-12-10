# Local changes

Active differences from upstream `@howaboua/pi-better-skills-tool@0.0.17`; see the [pinned baseline](../../UPSTREAM.md#源码基线).

- Resolve the optional Code Mode and Notebook Mode adapter through the workspace's public `@thelya/pi-codex-conversion/code-mode` export. Keep the upstream registration key so duplicate loads share one owner.
- Use `$skill` completion and explicit multi-skill delivery for user input, including manual-only skills. Reuse the upstream package inventory. Show idle invocations as skill cards; attach streaming invocations to the queued user message so Pi processes them together.
- Add `/skill-mode` to pin any loaded skill on a session branch across turns and compaction, with a picker, footer status, and deduplication against mentions.
- Filter skill commands from the slash menu and forward typed `/skill:` text unchanged. The model-facing `skills` tool and system prompt catalog removal still follow upstream.
