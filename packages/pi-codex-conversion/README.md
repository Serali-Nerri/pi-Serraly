# pi-codex-conversion

If you're expecting details about the code, you've come to the wrong place. Clone it and ask your Clanka.

Pi already runs GPT models. This extension gives them Codex-shaped tools and prompt handling, then adds voice, compaction and OpenAI controls without turning the provider request into a schema landfill.

For the argument and token numbers, read [How I gave Pi 17 tools without loading 17 schemas](https://howaboua.dev/writing/how-i-gave-pi-17-tools-without-loading-17-schemas/). This README is for using the thing.

## What you get

- Codex-shaped shell, patch and image tools
- tools composed in one-shot JavaScript, conversation-local VM Code or a persistent TypeScript notebook
- foreground, background and interactive shell sessions with resumable output
- image descriptions for blind models
- realtime voice, push-to-dictate and a remote voice interface for your phone or browser
- OpenAI reasoning, verbosity, fast mode, cache controls, usage and compaction
- compact Pi-native rendering, status and background-shell controls

Pi keeps its sessions, project context, skills and UI. The model gets the dialect it already knows.

Install [Imagegen](../pi-codex-imagegen) for image generation. Web search is an external extension, not part of this repository.

## Install

Prepare the installation workspace as described in [development](../../docs/development.md#本地安装工作区), then register its package path:

```bash
pi install ~/.pi/pi-Serraly/packages/pi-codex-conversion
```

Requires Pi 1.7.0 or newer and Node.js 22.19 or newer. Native helpers for macOS, Linux and Windows are bundled for x64 and arm64. TS Notebook has [narrower platform support](#code-mode-and-custom-tools).

Open `/codex` after installation. Scoped models use **VM Code** by default. Saved **Structured** settings switch to **VM Code** automatically.

**My recommended setup:** select **TS Notebook** under **General**, enable **Heavy system prompt overwrite**, and choose **Codex V2** compaction under **Context**. These are opt-in, but they're what I'm daily-driving and fine-tuning towards.

## Reference

<a name="modes"></a>

<details>
<summary><strong>Modes</strong></summary>

Choose an execution mode under `/codex` → **General**:

| Mode | How the model uses tools |
| --- | --- |
| **VM Code** | Composes tools in one JavaScript context kept for the conversation. |
| **Code** | Composes tools in one-shot JavaScript cells through `exec`, with `wait` for longer work. |
| **TS Notebook** | Uses a persistent TypeScript notebook with strict checking before execution and Node APIs. |

Code starts fresh for each cell. VM Code keeps `let`, `const`, `function` and `class` bindings for the conversation, without notebook controls or a saved heap. TS Notebook retains state between cells and provides notebook management controls. See [execution modes](#code-mode-and-custom-tools) below.

Under **Model scope**, choose **Automatic**, **All providers** or **Selected models**. Automatic covers recognised Codex and GPT routes. Use **Current model** to turn the adapter **On** or **Off** for the model selected in Pi. **Default** follows the scope. With **Selected models**, only models with an **On** rule use the adapter. Other models keep Pi's tool behaviour.

Pi tool allowlists and exclusions still apply. VM Code and Code require `exec` and `wait`. TS Notebook also requires `notebook`. If a required tool is unavailable, the adapter does not activate.

For voice and dictation without the Codex adapter, use a standalone voice extension such as GipPity Control.

The Codex toolset reads and searches files through `exec_command` and edits with `apply_patch`, hiding Pi's separate read, bash, find, grep, ls, edit and write tools while their replacements are callable. If a replacement is unavailable, the corresponding selected Pi tools remain available inside `exec`.

Background shells survive context compaction and Notes rollover. The agent receives a fresh shell inventory without changing the standing prompt. Uncollected completions reach active agents after the current tool batch and wake idle sessions, acknowledging results only after they are persisted. Use `write_stdin` for input or output needed before exit, not to poll for completion.

</details>

<a name="settings"></a>

<details>
<summary><strong>Settings</strong></summary>

`/codex` saves changes immediately. Changes made during a run apply after it settles. Voice stop, mute and server controls remain immediate.

| Tab | Covers |
| --- | --- |
| General | Settings scope, execution mode, model scope, prompt overwrite, time reminders |
| Context | Compaction method and retained user messages |
| Tools | Auto reasoning, image descriptions |
| OpenAI | Fast and Ultrafast modes, Daybreak, verbosity, transport, diagnostics, Responses Lite |
| Display | Statusline, tool naming and details, background shells |
| Voice | Realtime voice, remote access, summarisation, dictation, shortcuts, prompt paths |
| Usage | Spend by model and reset window, Codex limits, reset credits |
| About | GitHub, changelog, Discord, issues |

Open a tab directly with commands such as `/codex tools`, `/codex openai` or `/codex voice`.

### Global or project settings

The first setting chooses **Global** or **This project**. Global settings live in `~/.pi/agent/pi-codex-conversion.json`. Project settings create a snapshot at `.pi/pi-codex-conversion.json`, read only in trusted folders.

Switching back to Global removes the project's overrides. Run `/reload` after editing configuration files by hand.

Pi Codex upgrades older settings files on session start, including project files in trusted folders. It leaves current files and unrelated fields alone.

### Tool details

**Minimal** keeps nested tool results and patch summaries visible while hiding ordinary cell output behind an expand hint. **Compact**, the default, adds a short cell output preview. **Preview** also shows cell source and patch diff previews.

Press **Ctrl+O** to expand tool output and see the available source, output and diffs in any mode. This changes the display, not what the model receives.

### Optional controls

- **Heavy system prompt overwrite:** **Off** keeps Pi's default prompt and adds Codex guidance in plain prose. **On** replaces Pi's default instructions with shorter Codex guidance. Both preserve other extensions' contributions.
- **Current time reminders:** adds periodic time updates for the model. Choose 30 or 60 minutes under General. Off by default.
- **Auto reasoning:** asks supported GPT-6 models to adjust effort during work, never below your selected level. Your selection returns when the run settles. Off by default. The model can ignore the instruction, so this is not a guarantee of adaptive effort.
- **Fast Mode:** choose off, priority processing or Ultrafast independently for Astra, Sol, Terra and Luna. Availability depends on the model and account.
- **Daybreak:** requests the connected account's available Daybreak access program without changing the selected model. Requests stop if support cannot be confirmed. See [OpenAI's Daybreak guide](https://developers.openai.com/api/docs/guides/daybreak).

### Usage and quota

`/codex usage` shows recorded tokens, API-equivalent spend, Codex limits and reset credits. These dollar values are estimates, not subscription charges. Quota shares are approximate because other apps and devices can use the same allowance. Renamed providers and custom endpoints carry an accuracy warning.

`/codex usage analyse` asks your agent to inspect longer-term trends and reasoning levels. Tracking is local and stores no conversation content. The first view imports available session costs, but cannot recover missing calls or exact historical reset times.

When ordinary quota runs out, eligible accounts may receive **Luna Reserve**. PCC switches only after backend authorisation and asks you to send `continue`. It does not redeem reset credits automatically. An unlisted Reserve model uses stock Pi in Selected models scope; an explicit Off rule prevents automatic entry. Your original model returns after ordinary quota recovers, unless you choose another model first.

</details>

<a name="context-management"></a>

<details>
<summary><strong>Context management</strong></summary>

Choose under `/codex context`:

| Method | What survives compaction |
| --- | --- |
| **Pi summary** | A readable summary. Default. |
| **Codex V2** | An encrypted OpenAI checkpoint and recent user messages. |
| **Both** | The checkpoint plus a readable summary, at extra summarisation cost. |

V2 can preserve 16k, 32k or 64k of recent user messages verbatim. The default is 64k. This is not the total context limit.

V2 and Both require Codex or a configured compatible passthrough. **Choose Both before creating a checkpoint you need on a different provider or with the adapter off.** If you already have an encrypted-only checkpoint, convert it to a Pi summary before switching. Other routes use Pi summary without erasing your saved method.

For notes, history, context-window rollover and shared agent context, install [Agent Comms](../pi-agent-comms/docs/NOTES.md) and configure it under `/notes`. These are not built into PCC. Existing Notes-enabled PCC configurations require Agent Comms to be loaded or that old continuity setting to be explicitly disabled.

</details>

<a name="cache-diagnostics"></a>

<details>
<summary><strong>Cache and diagnostics</strong></summary>

Pi's footer shows cache percentage. Enable **Codex diagnostics** under `/codex openai` for connection status:

| Status | Meaning |
| --- | --- |
| `HIT • WS delta` | Cached input reported and only continuation input sent |
| `HIT • WS full` | A full request was needed, but the prompt cache still hit |
| `MISS` | No cached input reported |
| `WS retry` | Retrying the WebSocket connection |
| `WS → SSE` | Switched to SSE after WebSocket recovery |

**Prompt caching and WebSocket continuation are separate.** A full request can still hit the cache.

**Request timeouts follow Pi.** Normal requests have no default response-header or stream-idle deadline. A caller's positive `timeoutMs` limits SSE response headers or WebSocket idle waits; zero disables it. SSE body streaming has no idle timeout. Stalled requests can therefore wait longer and may need manual cancellation. Existing recovery budgets and WebSocket setup/prewarm deadlines still apply.

**Status + log** writes diagnostic files to `~/.pi/agent/pi-codex-logs/`. They include usage, timings, retries and safe error metadata, but exclude prompts, tool arguments, images and credentials. These logs are useful when reporting a problem.

**Keepalive uses quota while idle and does not guarantee cache retention.** It is off by default. Astra, Sol and Terra offer per-project request intervals of 25 or 55 minutes. Luna has a global duration of 5, 10 or 15 minutes, with requests every 2.5 or 4.5 minutes until that duration expires.

</details>

<a name="code-mode-and-custom-tools"></a>

<details>
<summary><strong>Execution modes and custom tools</strong></summary>

Code downloads its runtime on first use. TS Notebook reuses matching installed packages or downloads them with npm. VM Code needs no separate runtime download. Cached runtimes work offline, and unselected modes do not download anything.

In TS Notebook, ask your agent to inspect, save, load or clean up notebook state. The `notebook` tool provides its own action help. **Restart and cancellation do not undo file changes or other external tool effects.**

If you used Deno Notebook, follow the [recovery and cleanup guide](https://github.com/IgorWarzocha/howaboua-pi-stuff/blob/main/docs/deno-to-ts-notebook.md). The old mode setting now selects TS Notebook, but Deno notebooks and profiles are not imported or deleted.

### TS Notebook

Select **TS Notebook** for strict TypeScript checking, retained type declarations, Node and Web APIs, and imports from local files or packages. Invalid code and tool arguments are rejected before execution. New npm dependencies require user approval.

Run Pi under Node on Linux or macOS with x64 or arm64, or Windows x64.

Variables, closures, class instances and module state survive between cells. Checkpoints save supported data and helpers, reporting anything that remains live-only. Custom snapshot and restore helpers can preserve additional objects. Restart restores the checkpoint, not arbitrary live-only state.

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

A script error keeps the bindings. A stall, cancellation, memory limit, `terminate` or conversation change drops them. When the binding inventory is refreshed, an idle VM at 90% of its memory budget also resets. Values saved with `store()` survive in-session VM resets, not a change of conversation.

Existing QuickJS Code settings (`js`) select VM Code automatically. Use **Code** if you need fresh JavaScript for every cell. Old JS Notebook files are neither loaded nor deleted.

### Extension tools and MCP

Installed Pi tools and enabled MCP servers are available inside Code, VM Code and TS Notebook. Configure MCP servers through Pi. Existing permissions, tool restrictions and disabled servers still apply.

Deferred-tool announcements group tools by their declared namespace, falling back to the registering extension when Pi provides a file source. Pass only verified MCP blocks or block arrays (often `result.content`) to `content(...)` to emit mixed text and images in their original order; serialize other values with `text(...)`. Resource blocks remain JSON text; audio and encrypted text are not supported.

`exec` and `wait` wait for their active Pi tool calls to return before yielding, even when the cell's yield timeout has elapsed. VM Code and TS Notebook use the `exec` yield timeout and `wait` to resume; only Code supports explicit `yield_control()`.

If a server is still connecting, the agent may need to retry its call. In fullscreen mode, click the script, console output or an individual nested call to expand or collapse it independently; **Ctrl+O** controls the whole card and resets local choices. Nested `view_image` calls show only title, path and errors, while top-level `view_image` and `image(...)` outputs are rendered once by Pi.

### Custom commands

Command-backed tools use TOML definitions in either location:

```text
~/.pi/agent/codex-conversion-custom-tools/
<project>/.pi/codex-conversion-custom-tools/
```

See the [working examples](./examples/custom-tools/) and [definition contract](./src/tools/code-mode/CUSTOM-TOOLS.md). For on-demand skill discovery, use a separate skills extension.

</details>

<a name="voice-dictation-and-remote-access"></a>

<details>
<summary><strong>Voice, dictation and remote access</strong></summary>

Choose **Voice model** in `/codex voice` or the browser interface. Changing the Pi model does not interrupt a voice call.

| Voice model | Credential |
| --- | --- |
| `codex-live-1.1`, the default | Pi's legacy `openai-codex` login |
| `api-live-1.1` | An OpenAI API key configured in Pi |
| `realtime-2.1` | An OpenAI API key configured in Pi |
| `realtime-2.1-mini` | An OpenAI API key configured in Pi |

Codex Live and dictation use OAuth through `/login openai-codex`. Selecting an API voice model does not change dictation's login. For API voice models, enter the exact, case-sensitive Pi provider name in **API provider** in terminal or LAN voice settings. The default is `openai`. GipPity uses that provider's API key, headers and compatible endpoint without storing or displaying the key. Missing keys, OAuth credentials and invalid endpoints are rejected without falling back to another account. Changes apply on the next call. API voice calls are billed separately through the selected provider. Sign in with ChatGPT does not provide this API access or replace the legacy Codex login.

Codex Live can use the Codex login directly or a configured gateway. Set **Codex Live provider** and **Codex Live base URL** under `/codex voice`; leave both blank for the direct login route. Invalid gateway values remain editable and are rejected when a call starts. These settings do not change chat or dictation routing.

Codex Live rewrites the current voice conversation interval into a self-contained task before sending it to Pi. **Task delegation model** shows the configured model without a picker. Change `voice.taskDelegationModel` in the JSON configuration to use another `provider/model` value. The default is `openai-codex/gpt-6-luna`. Choose **Task delegation reasoning** separately in terminal or LAN settings. It defaults to `low` and is independent of voice context summarisation. These settings apply only to Codex Live; GPT-Realtime still sends tasks directly through `send_task`.

GPT Live 1.1 on the API uses the current Pi model to prepare voice requests before sending them to Pi. The **Default** context summarisation setting also uses the current Pi model for API Live.

Realtime models use `send_task` to send Pi a self-contained task with relevant voice-discussion decisions and constraints. Busy Pi sessions receive it as steering, with existing tools and confirmations preserved. Realtime models can also use developer-registered voice tools. Optional **Realtime web search** uses an external compatible web-search service when loaded.

| Shortcut | Action |
| --- | --- |
| `Ctrl+Alt+Space` | Toggle realtime voice |
| `Ctrl+Alt+M` | Mute or unmute |
| `Ctrl+Alt+D` | Push-to-dictate. Toggle behaviour is available in the Voice tab |
| `Ctrl+Alt+G` | Toggle the remote voice server |

Audio follows system defaults. Select devices under Voice if needed. Dictation puts an editable transcript in Pi's input.

Choose primary and alternate voices in the Voice tab or browser interface. Codex Live and Realtime keep separate voice choices, defaulting to Cove and Ember for Codex Live, Marin and Cedar for Realtime. Model and voice changes apply to the next call without replacing the current call. With Shepherdr, transferring voice to another session alternates the voice and gives an arrival greeting. **Refresh voice context** summarises and restarts voice after rollover or compaction.

Customise the voice prompt at `~/.pi/agent/REALTIME-SYSTEM-PROMPT.md`. Trusted projects can append `.pi/REALTIME-SYSTEM-PROMPT.md`. Your custom prompts are not rewritten automatically.

### Use voice from another device

**The remote server has no authentication. Keep it on a trusted network.**

Run `/codex voice server`, open its HTTPS address on your phone or another computer, and accept the local certificate. The browser provides voice, mute, editable dictation, typed prompts and Pi activity. Moving between devices does not restart the host's voice call.

For automation, use `/codex voice server ensure` to start the listener only if needed, or `/codex voice server status` to inspect it without changing it. The bare `/codex voice server` command remains a toggle. Starting the listener does not start a voice call.

Append a UUID v4 to either explicit `ensure` or `status` command to write a JSON receipt at `<Pi agent directory>/runtime/voice-requests/<UUID>.json`. Receipts are written atomically with private permissions. Each records `version: 1`, `requestId`, `action`, `provider: "codex"`, `sessionId`, `terminalId`, `status`, `running`, `urls` and `browserAttached`, plus `error` on failure. `terminalId` is null outside Herdr. `status` is `running`, `stopped` or `error`. `browserAttached` means a browser audio socket is open, not that the voice provider is connected. Use a fresh UUID for each request, wait for its receipt and remove it after reading. Without a UUID, results appear in Pi. The command does not open a browser; use the reported HTTPS URL manually on a trusted device.

Use `/codex voice stop` to stop voice. The remote server stops when its owning Pi session changes.

</details>

<a name="models-and-providers"></a>

<details>
<summary><strong>Models and providers</strong></summary>

PCC supports GPT-6 Astra, Sol and Luna, GPT-6.1 Sol and Terra, and GPT-6.2 Sol and Astra, with Responses Lite and live reasoning adjustments on Codex transport. Available context sizes and reasoning levels depend on the selected model. Cost estimates use [published API rates](https://developers.openai.com/api/docs/pricing).

An explicit **On** rule for a compatible Responses passthrough also makes it eligible for provider features such as Codex V2 compaction and Proxy Responses Lite.

Upgrading from **Additional providers**: when you activate a previously enabled Responses model in **Automatic** or **All providers**, PCC saves it as **On** in the settings file that enabled its provider. Existing model rules take precedence over old provider lists. Set a migrated model to **Default** to follow the scope without importing its old provider choice again. To stop importing models you have not used yet, remove the old `scope.additionalProviders` list from the settings file.

In JSON, `scope.modelOverrides` maps exact Pi provider IDs to model IDs, for example `{"my-proxy":{"gpt-6-sol":true,"gpt-6-luna":false}}`. Use `true` for **On**, `false` for **Off** and `null` for **Default**. A trusted project's rule takes precedence over the matching global rule. A missing rule can inherit a global rule or import the old provider choice.

Codex Live voice, dictation, usage and image descriptions can use the Codex login while another provider's model is active. Realtime voice models use the API provider selected in voice settings instead. The separate web and image-generation extensions also use their configured access independently.

</details>

<a name="troubleshooting"></a>

<details>
<summary><strong>Troubleshooting</strong></summary>

- **No voice device:** check the input and output devices under Voice, then restart the call.
- **Browser microphone blocked:** use the HTTPS address and accept its certificate. Browsers block microphones on plain LAN HTTP.
- **Runtime download failed:** check npm, registry or proxy access, then retry. Downloaded runtimes are cached.
- **TS cannot start:** check its platform requirements above and that npm installs optional dependencies.
- **Bundled helper cannot run:** report the platform and error. Custom builds can be selected with `tools.customRustBinariesDir`, followed by `/reload`. Do not replace system glibc.
- **Configured provider fails:** the endpoint must support the selected API and features, including Responses Lite or native compaction when enabled.

See [`CHANGELOG.local.md`](./CHANGELOG.local.md) for local changes, [`CHANGELOG.md`](./CHANGELOG.md) for upstream releases, [`UPSTREAM_SYNC.md`](./UPSTREAM_SYNC.md) for synchronization notes or [report an issue](https://github.com/IgorWarzocha/howaboua-pi-stuff/issues). Session startup does not poll npm for updates.

</details>

<a name="extension-apis"></a>

<details>
<summary><strong>Building an integration</strong></summary>

Normal Pi tools work with PCC without additional registration. The [Code Mode example](./examples/code-mode-extension) shows custom tool integration. PCC exposes `code-mode`, `code-mode-hooks`, `code-mode-preflight`, `developer-messages`, `compaction`, `agent-relationship`, `apply-patch-display`, `realtime-voice` and `host-settings` entry points; shared notes and context belong to [Agent Comms](../pi-agent-comms/README.md).

The `host-settings` entry point exports `hostSettings` for reading or patching global voice settings without starting Pi or voice. To expose a tool directly to Realtime voice models, use `registerGippityVoiceTool` from `@howaboua/pi-codex-conversion/realtime-voice` during extension loading; calls snapshot registered tools at startup.

</details>

## License

MIT. Bundled and vendored third-party components retain their own licences and notices.
