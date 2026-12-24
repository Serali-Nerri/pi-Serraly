# pi-codex-conversion

Pi Codex Conversion (PCC) adds TypeScript cells, shell sessions, patches and media inspection to Pi without requiring a particular provider.

## What you get

- Codex-shaped shell, patch and media tools
- tools composed in TypeScript cells that keep their variables
- PCC Notebook, a project file of scripts you and the agent share
- foreground, background and interactive shell sessions with resumable output
- optional image descriptions for text-only models using a vision model you choose
- compact Pi-native rendering, status and background-shell controls

Pi keeps its sessions, project context, skills and UI. The model gets the dialect it already knows.

Install [Pi Codex Provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider) for Codex transport, native compaction and OpenAI controls. Either extension works on its own.

With both extensions installed, select **GPT-6.3 Astra** and ask it to listen to a local file, for example: "Where does the guitar come in on `demo.wav`?" The recording goes to the model and stays in the Pi session history.

WAV, MP3, M4A and Ogg files are sent as they are. Other formats, and clips cut with a start and end, go through `ffmpeg`. Split recordings longer than 20 minutes first.

Install [Pi Live Voice](https://www.npmjs.com/package/@howaboua/pi-live-voice) for realtime voice, dictation and remote browser control, or [Web Run](https://www.npmjs.com/package/@howaboua/pi-codex-web-run) / [Imagegen](https://www.npmjs.com/package/@howaboua/pi-codex-imagegen) for web search or image generation.

## Install

```bash
pi install npm:@thelya/pi-codex-conversion
```

Requires Pi 1.11.0 and Node.js 24 or newer. Psychoscript and PCC Notebook need the optional Psychoscript dependency (and Bun 1.4+ if running Pi with Bun). Without it, cells run in [VM Code](#vm-code). The native `exec_bridge` binaries for macOS, Linux and Windows are bundled for x64 and arm64.

New installs start with the recommended settings: PCC Notebook, auto reasoning and hourly time reminders on, for models from every provider. Change them in `/pcc`, or run `/pcc recommended` to go back. It shows what would change and asks first.

## Upgrading from 5.x

Version 6 has one way to run cells. **Code**, **VM Code**, **Psychoscript Code**, **Psychoscript Notebook** and **TS Notebook** are no longer separate choices, and the `notebook` tool is gone. Startup migrates older settings. PCC Notebook defaults to on where supported; the compact prompt is now the only built-in style. Turn the notebook off in `/pcc` if you don't want it.

Old notebooks are not loaded or deleted. Run `/notebook convert` in the project to get a prompt that asks the agent to move the useful parts to `.pi/notebook.ts`. If you used a Psychoscript profile, note its exact name before upgrading and run `/notebook convert MyProfile` in the original folder. The name only locates old data for conversion. Startup cannot find those folders by project path alone. Review the suggested migration before sending it. Cells can't import npm packages or use Node APIs, so helpers that did need rewriting.

`view_media` replaces `view_image` and `read_audio`. Update tool allowlists, permission rules and scripts; send returned blocks with `content()`. File patches and image processing now run in TypeScript. `tools.customRustBinariesDir` only affects `exec_bridge`.

Provider features that previously lived in this package now require [Pi Codex Provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider). Install it before resuming sessions that depend on an encrypted Codex V2 checkpoint. Open `/openai-codex` for those settings. The tools and prompts stay here.

If your old settings enable Notes, install [Agent Comms](../agent-comms) or explicitly set `compaction.continuity` to `"compaction"` in the legacy settings file.

## Reference

<a name="modes"></a>
<a name="models-and-providers"></a>

<details>
<summary><strong>Models and tools</strong></summary>

Under **Model scope**, choose **Automatic (Codex and GPT)**, **All providers**, or **Selected models**. Use **Current model** to turn Codex tools **On** or **Off** for the model selected in Pi. **Default** follows the scope. With **Selected models**, only models with an **On** rule use Codex tools. Other models keep Pi's default tool behaviour.

Pi tool allowlists and exclusions still apply. Codex tools need `exec` and `wait`. If either is unavailable, Codex tools stay inactive.

While `exec` and `wait` are active, use the cell catalogue instead of Pi’s native `codemode` and built-in `tool_search`. MCP server summaries use the corresponding `exec` bindings. Pi retains the selection for model changes, reloads and tree navigation.

- `exec_command` replaces `read`, `bash`, `find`, `grep` and `ls`. Its shell receives `PI_SESSION_ID`, `PI_SESSION_FILE`, `PI_PROVIDER`, `PI_MODEL` and `PI_REASONING_LEVEL` from the current session, omitting missing values.
- `apply_patch` independently replaces `edit` and `write`. A move to the same file, including a case-only rename on a case-insensitive volume, is rejected before writing. Omit `Move to:` to edit in place.
- If a replacement is unavailable, only the corresponding selected Pi tools remain available in `exec`. A failed call does not trigger a retry through another tool.

Pi, PCC and Better Skills share one `<skills>` section chosen at render time. PCC does not insert or rewrite a skills directory in a full prompt override.

Background shells survive context compaction and Notes rollover. The agent receives a fresh shell inventory without changing the standing prompt. If a command finishes with an uncollected result, PCC wakes the agent only when idle. Normal monitoring remains primary; these notices are a safety net.

</details>

<a name="settings"></a>

<details>
<summary><strong>Settings</strong></summary>

`/pcc` saves changes immediately. Changes made during a run apply after it settles.

| Tab     | Covers                                                           |
| ------- | ---------------------------------------------------------------- |
| General | Settings scope, PCC Notebook, model scope, time reminders        |
| Tools   | Auto reasoning, image description fallback and model             |
| Display | Status line, custom tool labels, tool details, background shells |

Open a tab directly with commands such as `/pcc tools` or `/pcc display`.

### Global or project settings

The first setting chooses **Global** or **This project**. Global settings live in `~/.pi/agent/pi-codex-conversion.json`. Project settings create a snapshot at `.pi/pi-codex-conversion.json`, read only in trusted folders.

Switching back to Global removes the project's overrides. Run `/reload` after editing configuration files by hand.

Pi Codex upgrades older settings files on session start, including project files in trusted folders. It leaves current files and unrelated fields alone.

### Tool details

**Minimal** keeps nested tool results and patch summaries visible while hiding ordinary cell output behind an expand hint. **Compact**, the default, previews up to three wrapped lines for standalone cells and hides ordinary cell output when nested tools already have cards. **Preview** also shows cell source and patch diff previews.

Click a script, nested tool or output in fullscreen mode to expand it independently. Press **Ctrl+O** to expand tool output and see the available source, output and diffs in any mode. This changes the display, not what the model receives.

### Optional controls

- **Current time reminders:** adds chronological UTC reminders across all providers without invalidating the static system prompt (using the developer role on compatible Responses routes). Checked during inference every 60 minutes by default; a reminder never starts a turn. Choose 30 minutes or Off under General.
- **Auto reasoning:** asks supported models (Claude 5+ and GPT-6+ on supported providers) to adjust effort during work without breaking prompt cache, never below your selected level. Your selection returns when the run settles. On by default. The model can ignore the instruction.
- **Persistent:** `/persistent` has the agent keep going until your goal is done, on any model PCC works with. Off by default. Its 24-hour work budget renews after 12 hours of continued work; this is not a deadline. It can sleep while it waits and may use significantly more quota. `/persistent on`, `/persistent off`, or `/persistent <task>` to start right away. Keep Pi running. On GPT-6.3 Astra, [Pi Codex Provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider) adds the mode Codex has for it.
- **Images, audio and video:** the agent opens files with `view_media`. Any model that sees images gets a video as frames with their times, up to 96 at once, and can zoom in on a moment. Hearing and real video come with our providers: GPT-6.3 Astra through [Pi Codex Provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider) hears sound, and Gemini 4 through [Pi Google Interactions](https://www.npmjs.com/package/@howaboua/pi-google-interactions-provider-beta) takes the original file. Video, HEIC photos and most audio need `ffmpeg`. If it’s missing, the agent tells you and offers to install it.
- **Image description fallback:** off by default. In Global → Tools, turn it on and choose an **Image description model** configured in Pi. For text-only models, `view_media` sends the image and a fixed prompt to that model's provider via Pi's model registry. No Codex Provider install is required.

  Pi's **Block images** setting also blocks description requests. The text goes to the current model, and the image preview is saved in the local session history.

</details>

<a name="context-management"></a>
<a name="cache-diagnostics"></a>

For [compaction](https://www.npmjs.com/package/@howaboua/pi-codex-provider), [cache diagnostics](https://www.npmjs.com/package/@howaboua/pi-codex-provider) and [usage](https://www.npmjs.com/package/@howaboua/pi-codex-provider), see Pi Codex Provider. For notes, history, context-window rollover and shared agent context, install [Agent Comms](../agent-comms) and use `/notes`.

<a name="code-mode-and-custom-tools"></a>

<details>
<summary><strong>Cells, PCC Notebook and custom tools</strong></summary>

The agent works through short TypeScript cells. Variables and functions stay available for the whole conversation. Types are erased, not checked. Cells have no Node APIs, imports, network or timers. The agent uses tools for that. Large idle values move to disk.

### PCC Notebook

`.pi/notebook.ts` holds scripts and values you and the agent share. Every chat in the project can use them by name:

```ts
// Lists dependencies that aren't pinned to an exact version
async function findLoosePins() {
	const { output } = await tools.exec_command({ cmd: "cat package.json" });
	const deps = JSON.parse(output).dependencies ?? {};
	return Object.entries(deps).filter(([, version]) => /^[\^~]/.test(version));
}
```

Run `/notebook` to edit it in `$VISUAL` or `$EDITOR`, or change the file any other way. Open chats pick up changes with their next cell. The agent reads each script's name, arguments and the comment above it. It can save its own scripts and repair ones that stop working. If the file has a mistake, `/notebook` and the agent both say so, and an open chat keeps the last working version.

- Write functions, `const`, `let` and `class` at the top level.
- Loading the file only declares things. Scripts can't call tools until a cell runs them.
- With the notebook on, `store()` and `load()` share `.pi/notebook.json` across chats using the same directory. `store(key, undefined)` removes a value. Other chats see the deletion on their next cell. Variables declared in an ordinary cell stay in that chat.
- Both files are plain text. Commit them if you want to share them. **Don't put secrets in them.**
- The agent loads them unless you declined to trust the folder. Pi only asks about folders with their own `.pi` settings, extensions, skills, prompts, themes or MCP servers, so read a `.pi/notebook.ts` that came with someone else's project.

Turn off **PCC Notebook** under `/pcc` → **General** to stop loading both files. With the notebook off, `store()` and `load()` use a separate set of values for this chat. Switching it on or off never copies values between the two stores or resets ordinary cell variables. [Pi Roam](../../../roam/plugins/codex-conversion) works the same way.

### VM Code

Cells run in VM Code when Psychoscript can’t run: on Bun older than 1.4, or when it was installed without optional dependencies. `/pcc` says which. Cells are JavaScript there and PCC Notebook is unavailable. `store` and `load` keep values for the conversation only.

Under Node.js, the worker's JavaScript heap is capped at 256 MiB. Under Bun 1.4.4 or later, including standalone Pi, the evaluator runs in a separate process with a 320 MiB memory budget.

- **Linux:** systemd and cgroup v2 enforce a hard process limit with no swap. A working systemd user session is required.
- **macOS and Windows:** a watchdog stops the evaluator when its resident memory exceeds the budget. A fast allocation can exceed the budget before the watchdog reacts.

If the evaluator cannot start, use Pi under Node.js.

Top-level `await` works, and `const`, `var` and function hoisting stay the same as a cell without `await`. The environment has no Node APIs, imports, direct network access or timers. The agent uses tools for host operations.

VM Code is not an isolation boundary for untrusted code.

Press Esc to cancel a running tool. If the cell can finish handling cancellation, its variables and functions remain available. Cancellation does not undo changes the cell already made.

If JavaScript cannot stop, VM Code replaces the evaluator. That clears bindings, as do a stall, a memory limit or explicit `terminate`. Values saved with `store()` survive evaluator resets but not a conversation change.

### Extension tools and MCP

Installed Pi tools and enabled MCP servers are available in cells. Configure MCP servers through Pi. Existing permissions, tool restrictions and disabled servers still apply.

Each MCP server has one binding. For a server named `github`, `tools.mcp__github()` lists its tools. Pass `{tool}` to see a tool's arguments, or `{tool, args}` to call it. Use `args: {}` for a call with no arguments.

Call `tools.models({})` in `exec` to see the arguments and available model IDs for `classify` and `generate_images`. The selected provider handles the request using your Pi credentials. Your chat model stays the same.

Use `content(result.content)` to emit mixed MCP text, images and supported audio in their original order. The helper also accepts a single content block. Resource blocks remain JSON text. Encrypted text is not supported.

`exec` and `wait` wait for their active Pi tool calls to return before yielding, even when the cell's yield timeout has elapsed.

If a server is still connecting, the agent may need to retry its call. Use **Ctrl+O** to expand or collapse tool details, or click individual notices in fullscreen mode.

### Custom commands

Command-backed tools use TOML definitions in either location:

```text
~/.pi/agent/codex-conversion-custom-tools/
<project>/.pi/codex-conversion-custom-tools/
```

See the [working examples](./examples/custom-tools/) and [definition contract](./src/tools/code-mode/CUSTOM-TOOLS.md). For on-demand skill discovery, use [Better Skills Tool](../better-skills-tool).

</details>

<a name="troubleshooting"></a>

<details>
<summary><strong>Troubleshooting</strong></summary>

- **PCC Notebook is unavailable:** run Pi under Node.js 24+ or Bun 1.4+ and reinstall Pi Codex Conversion with optional dependencies.
- **Bundled helper cannot run:** report the platform and error. Custom builds can be selected with `tools.customRustBinariesDir`, followed by `/reload`. Do not replace system glibc.

See the [changelog](./CHANGELOG.md) or [report an issue](https://github.com/Serali-Nerri/pi-Serraly/issues).

</details>

<a name="extension-apis"></a>

<details>
<summary><strong>Building an integration</strong></summary>

Normal Pi tools work with PCC without additional registration. For custom tool behaviour, shared agent context or developer messages, use the [public package exports](./package.json) and [Code Mode example](./examples/code-mode-extension).

</details>

## License

MIT. Bundled and vendored third-party components retain their own licences and notices.
