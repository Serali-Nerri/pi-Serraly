# @thelya/pi-codex-conversion

If you're expecting details about the code, you've come to the wrong place. Clone it and ask your Clanka.

Pi already runs GPT models. This extension gives them Codex-shaped tools and prompts without turning every request into a schema landfill.

For the argument and token numbers, read [How I gave Pi 17 tools without loading 17 schemas](https://howaboua.dev/writing/how-i-gave-pi-17-tools-without-loading-17-schemas/). This README is for using the thing.

## What you get

- Codex-shaped shell, patch and image tools
- tools composed in JavaScript cells or persistent notebooks, with optional strict TypeScript checks
- foreground, background and interactive shell sessions with resumable output
- optional image descriptions for text-only models using a vision model you choose
- compact Pi-native rendering, status and background-shell controls

Pi keeps its sessions, project context, skills and UI. The model gets the dialect it already knows.

Install [Pi Codex Provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.1.4) for Codex transport, native compaction and OpenAI controls. Either extension works on its own.

With both extensions installed, select **GPT-6.3 Astra** and ask it to listen to a local file. For example, "Where does the guitar come in on `demo.wav`?" Pi sends the recording to the model and keeps it in the session history.

`read_audio` is available when the current model and provider accept audio tool results. It reads WAV, MP3, M4A, WebM and Ogg files. Keep clips under 46.5 MiB, or under 24 MiB if you run VM Code on Bun. Split recordings longer than 20 minutes first.

Install [Pi Live Voice](https://www.npmjs.com/package/@howaboua/pi-live-voice/v/0.1.4) for realtime voice, dictation and remote browser control, or `@thelya/pi-codex-imagegen` for image generation. Web search is an external extension.

## Install

```bash
pi install npm:@thelya/pi-codex-conversion
```

For a local install, register `packages/pi-codex-conversion` from the prepared installation workspace described in the repository's `docs/development.md` (本地安装工作区).

Requires Pi 1.11.0 or newer and Node.js 24.0 or newer (both [Psychoscript modes](#psychoscript) also support Bun 1.4+). Native helpers for macOS, Linux and Windows are bundled for x64 and arm64. TS Notebook has [narrower platform support](#code-mode-and-custom-tools).

Open `/pcc` after installation. Scoped models use **VM Code** by default.

**My recommended setup:** select **TS Notebook** under **General** and enable **Compact system prompt**. With [Pi Codex Provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.1.4) installed, I also choose **Codex V2** compaction.

## Upgrading

In 5.3.0, integrations using `@thelya/pi-codex-conversion/code-mode` must replace `discovery: "help"` with `discovery: "empty"`. See [Building an integration](#extension-apis).

Provider features that previously lived in this package now require [Pi Codex Provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.1.4). Install it before resuming sessions that depend on an encrypted Codex V2 checkpoint. Open `/openai-codex` for those settings. The tools and prompts stay here.

Built-in voice and dictation have moved to [Pi Live Voice](https://www.npmjs.com/package/@howaboua/pi-live-voice/v/0.1.4). Use `/live-voice` there.

Saved **Structured** settings switch to **VM Code** automatically. If your old settings enable Notes, install Agent Comms or explicitly set `compaction.continuity` to `"compaction"` in the legacy settings file.

## Reference

<a name="modes"></a>
<a name="models-and-providers"></a>

<details>
<summary><strong>Modes</strong></summary>

Choose an execution mode under `/pcc` → **General**:

| Mode                      | How the model uses tools                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------- |
| **VM Code**               | Composes tools in one JavaScript context kept for the conversation.                                  |
| **Code**                  | Composes tools in one-shot JavaScript cells through `exec`, with `wait` for longer work.             |
| **Psychoscript Code**     | Reuses JavaScript bindings between calls and moves large idle values to disk.                        |
| **Psychoscript Notebook** | Accepts TypeScript syntax without type checking. Supports checkpoints and concurrent isolated cells. |
| **TS Notebook**           | Uses a persistent TypeScript notebook with strict checking before execution and Node APIs.           |

Code starts fresh for each cell. VM Code keeps `let`, `const`, `function` and `class` bindings for the conversation, without notebook controls or a saved heap. TS Notebook retains state between cells and provides notebook management controls. See [execution modes](#code-mode-and-custom-tools) below.

Under **Model scope**, choose **Automatic (Codex and GPT)**, **All providers**, or **Selected models**. Use **Current model** to turn Codex tools **On** or **Off** for the model selected in Pi. **Default** follows the scope. With **Selected models**, only models with an **On** rule use Codex tools. Other models keep Pi's default tool behaviour.

Pi tool allowlists and exclusions still apply. All modes require `exec` and `wait`. Both notebooks also require `notebook`. If a required tool is unavailable, Codex tools stay inactive.

The Codex toolset reads and searches through `exec_command` and edits with `apply_patch`. When callable, those tools hide Pi's `read`, `bash`, `find`, `grep`, and `ls` or `edit` and `write`, respectively. If a replacement is unavailable, the corresponding selected Pi tools remain available inside `exec`.

Pi lists skills when `read` or `bash` is selected, even if hidden. If neither is selected (for example, with `--no-builtin-tools`), Conversion lists the skills Pi loaded when `exec` is active. **Compact system prompt** shortens the list format. If Pi selects the `skills` tool, Better Skills supplies the list regardless of this setting. Tool changes in `before_agent_start` apply to the same request. Neither extension edits skill lists in another extension's full prompt override.

Background shells survive context compaction and Notes rollover. The agent receives a fresh shell inventory without changing the standing prompt. Uncollected completions are delivered at a completed tool boundary or wake an idle session.

</details>

<a name="settings"></a>

<details>
<summary><strong>Settings</strong></summary>

`/pcc` saves changes immediately. Changes made during a run apply after it settles.

| Tab     | Covers                                                                             |
| ------- | ---------------------------------------------------------------------------------- |
| General | Settings scope, execution mode, model scope, compact system prompt, time reminders |
| Tools   | Auto reasoning, image description fallback and model                               |
| Display | Status line, custom tool labels, tool details, background shells                   |

Open a tab directly with commands such as `/pcc tools` or `/pcc display`.

### Global or project settings

The first setting chooses **Global** or **This project**. Global settings live in `~/.pi/agent/pi-codex-conversion.json`. Project settings create a snapshot at `.pi/pi-codex-conversion.json`, read only in trusted folders.

Switching back to Global removes the project's overrides. Run `/reload` after editing configuration files by hand.

Pi Codex upgrades older settings files on session start, including project files in trusted folders. It leaves current files and unrelated fields alone.

### Tool details

**Minimal** keeps nested tool results and patch summaries visible while hiding ordinary cell output behind an expand hint. **Compact**, the default, keeps cell headers visible and hides ordinary cell output behind an expand hint when nested tools ran. Standalone cells preview up to 3 output lines. **Preview** shows up to 3 lines of cell source, up to 5 lines of cell output, and patch diff previews.

Collapsed `exec_command` previews show up to 4 visual lines, including timing when available. If output is omitted, an expand hint appears above the preview.

Press **Ctrl+O** to expand tool output and see the available source, output and diffs in any mode. This changes the display, not what the model receives.

### Optional controls

- **Compact system prompt:** **Off** keeps Pi's default prompt and adds Codex guidance in plain prose. **On** replaces Pi's default instructions with shorter Codex guidance. Both preserve other extensions' contributions.
- **Current time reminders:** adds chronological UTC reminders across all providers without invalidating the static system prompt (using the developer role on compatible Responses routes). Choose 30 or 60 minutes under General. Off by default.
- **Auto reasoning:** asks supported models (Claude 5+ and GPT-6+ on supported providers) to adjust effort during work without breaking prompt cache, never below your selected level. Your selection returns when the run settles. Off by default. The model can ignore the instruction.
- **Image description fallback:** off by default. In Global → Tools, turn it on and choose an **Image description model** configured in Pi. For text-only models, `view_image` sends the image and a fixed prompt to that model's provider via Pi's model registry. No Codex Provider install is required.

  Pi's **Block images** setting also blocks description requests. The text goes to the current model, and the image preview is saved in the local session history.

</details>

<a name="context-management"></a>
<a name="cache-diagnostics"></a>

For compaction, cache diagnostics and usage, see [Pi Codex Provider](https://www.npmjs.com/package/@howaboua/pi-codex-provider/v/0.1.4). For notes, history, context-window rollover and shared agent context, install Agent Comms and use `/notes`; see its `docs/NOTES.md` guide.

<a name="code-mode-and-custom-tools"></a>

<details>
<summary><strong>Execution modes and custom tools</strong></summary>

Code downloads its runtime on first use. TS Notebook reuses matching installed packages or downloads them with npm. VM Code needs no separate runtime download. Cached runtimes work offline, and unselected modes do not download anything.

In TS Notebook, ask your agent to inspect, save, load or clean up notebook state. **Restart and cancellation do not undo file changes or other external tool effects.**

The old Deno Notebook mode setting now selects TS Notebook, but Deno notebooks and profiles are not imported or deleted.

### Psychoscript

Both modes run confined JavaScript. Use tools for host operations. Large idle values move to disk in either mode. Choose **Psychoscript Notebook** to save and restore checkpoints or run isolated cells. Choose **TS Notebook** instead if you need type checking or Node APIs.

Reset clears the current notebook’s bindings. It keeps named profiles and leaves shared data on disk because another live notebook may still need it.

If the Psychoscript modes are missing from `/pcc`, run Pi under Node.js 24+ or Bun 1.4+ and reinstall Pi Codex Conversion with optional dependencies enabled. If you already saved a Psychoscript mode, Codex tools stay inactive until you meet those requirements or choose another mode under **General**. Your saved choice is preserved.

### TS Notebook

Select **TS Notebook** for strict TypeScript checking, retained type declarations, Node and Web APIs, and imports from local files or packages. The notebook allows parameters with an implicit `any` type (`TS7006`) in the current cell, for example in callbacks on JSON data. Other type errors still block execution. New npm dependencies require user approval.

Run Pi under Node on Linux or macOS with x64 or arm64, or Windows x64.

Variables, closures, class instances and module state survive between cells. Checkpoints save supported data and helpers, reporting anything that remains live-only. Custom snapshot and restore helpers can preserve additional objects. Restart restores the checkpoint, not arbitrary live-only state.

If an older checkpoint saved a value named `audio`, that value takes precedence over the `audio()` output helper in both normal and isolated cells. The helper becomes available again when you release the binding.

Concurrent isolated cells start from the last checkpoint and save separate candidates. Loading one replaces the live notebook rather than automatically merging changes. Releasing bindings also rebuilds the kernel and clears live-only values.

### VM Code

Select **VM Code** to compose tools in JavaScript while keeping `let`, `const`, `function` and `class` bindings across `exec` calls in the conversation. `exec` and `wait` stay the same, and tools stay `tools.name`.

VM Code runs one cell at a time in a conversation-local context. `store` and `load` keep conversation-local JSON without writing to disk.

Under Node.js, the worker's JavaScript heap is capped at 256 MiB. Under Bun 1.4.4 or later, including standalone Pi, the evaluator runs in a separate process with a 320 MiB memory budget.

- **Linux:** systemd and cgroup v2 enforce a hard process limit with no swap. A working systemd user session is required.
- **macOS and Windows:** a watchdog stops the evaluator when its resident memory exceeds the budget. A fast allocation can exceed the budget before the watchdog reacts.

If the evaluator cannot start, use Pi under Node.js or select **Code**.

Top-level `await` works, and `const`, `var` and function hoisting stay the same as a cell without `await`. The environment has no Node APIs, imports, direct network access or timers. The agent uses tools for host operations.

VM Code is not an isolation boundary for untrusted code.

A script error keeps the bindings. A stall, cancellation, memory limit, `terminate` or conversation change drops them, and the next `exec` starts fresh.

Existing QuickJS Code settings (`js`) select VM Code automatically. Use **Code** if you need fresh JavaScript for every cell. Old JS Notebook files are neither loaded nor deleted.

### Extension tools and MCP

Installed Pi tools and enabled MCP servers are available in all execution modes. Configure MCP servers through Pi. Existing permissions, tool restrictions and disabled servers still apply.

When `view_media` is active, PCC hides its own `view_image` tool and restores it when you switch back.

Each MCP server has one binding. For a server named `github`, `tools.mcp__github()` lists its tools. Pass `{tool}` to see a tool's arguments, or `{tool, args}` to call it. Use `args: {}` for a call with no arguments.

Call `tools.models({})` in `exec` to see the arguments and available model IDs for `classify` and `generate_images`. The selected provider handles the request using your Pi credentials. Your chat model stays the same.

Use `content(result.content)` to emit mixed MCP text, images and supported audio in their original order. The helper accepts a single content block or a string. It emits strings as text and resource blocks as JSON text. Encrypted text is not supported.

`exec` and `wait` wait for their active Pi tool calls to return before yielding, even when the cell's yield timeout has elapsed.

If a server is still connecting, the agent may need to retry its call. Use **Ctrl+O** to expand or collapse tool details, or click individual notices in fullscreen mode.

### Custom commands

Command-backed tools use TOML definitions in either location:

```text
~/.pi/agent/codex-conversion-custom-tools/
<project>/.pi/codex-conversion-custom-tools/
```

See the [working examples](./examples/custom-tools/) and [definition contract](./src/tools/code-mode/CUSTOM-TOOLS.md).

</details>

<a name="troubleshooting"></a>

<details>
<summary><strong>Troubleshooting</strong></summary>

- **Runtime download failed:** check npm, registry or proxy access, then retry. Downloaded runtimes are cached.
- **TS cannot start:** check its platform requirements above and that npm installs optional dependencies.
- **Bundled helper cannot run:** report the platform and error. Custom builds can be selected with `tools.customRustBinariesDir`, followed by `/reload`. Do not replace system glibc.

See the [changelog](./CHANGELOG.md) or [report an issue](https://github.com/IgorWarzocha/howaboua-agent-stuff/issues).

</details>

<a name="extension-apis"></a>

<details>
<summary><strong>Building an integration</strong></summary>

Normal Pi tools work with PCC without additional registration. Use the [Code Mode example](./examples/code-mode-extension) to integrate a custom tool.

</details>

## License

MIT. Bundled and vendored third-party components retain their own licences and notices.
