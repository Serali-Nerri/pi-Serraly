# @thelya/pi-auto-trees

Adds three commands for carrying useful context through long Pi sessions without keeping every dead end and debugging turn.

## Install

```bash
pi install npm:@thelya/pi-auto-trees
```

For a local install, register `pi/extensions/auto-trees` from the prepared installation workspace described in the repository's `docs/development.md` (本地安装工作区).

Try it for one session:

```bash
pi --no-extensions --no-skills -e ~/.pi/pi-Serraly/pi/extensions/auto-trees
```

Requires Pi 1.11.0 or newer. The commands work with or without Pi Codex Conversion 6.1+. With an active `@howaboua/pi-live-voice` session, Auto Trees can announce the start and completion of `/end`.

## Usage

1. Run `/prime <scope>` to orient the agent on a repository area. When the agent fully settles, the extension marks the resulting conversation point automatically.
2. Complete a coherent chunk of work.
3. Run `/end`.

`/prime` defaults to the current repository when no scope is supplied. It can be repeated for different scopes; each completed priming turn gets its own marker.

`/prime` asks the agent for a concise orientation briefing and does not ask it to implement anything. The automatic marker is set only after Pi reports that the agent is fully settled, including any retry or compaction work.

Use `/marker` to mark the current conversation point without a priming turn. It waits for Pi to become idle before setting the checkpoint. Usage records from Suggestions and other background requests do not count as conversation points.

`/end` summarizes the conversation since the marker, navigates back to that point, carries the summary forward, and advances the marker. It uses Pi's normal summary guidance, without assuming the conversation is about coding.

When Agent Comms exposes `new_context` as an active tool, `/end` delegates summarization to Pi’s tree navigation instead of overriding the summary model. It does not invoke `new_context` or write Notes.

### `/end` modes

- `/end` — summarize the conversation since the marker
- `/end git` — also capture the commit that should be made
- `/end full` — equivalent to `/end`
- `/end <guidance>` — add a custom focus, for example `/end focus on API changes and migration notes`

The marker is stored in the session branch and restored when you return to it. Existing labels are preserved if the checkpoint already has one.

## Configuration

On first load, the extension creates `~/.pi/agent/pi-auto-trees.json`, or the equivalent path under `$PI_CODING_AGENT_DIR`.

```json
{
	"summary": {
		"enabled": true,
		"model": "openai-codex/gpt-6-luna",
		"thinking": "low"
	}
}
```

`/end` uses the configured lightweight model for branch summaries when `new_context` is not active. If that model or its credentials are unavailable, the extension reports the fallback and uses Pi's current session model.

## Local development

```bash
bun install
bun run check
pi -e ./index.ts
```
