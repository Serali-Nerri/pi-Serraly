# Changelog

## 5.1.3

- Removed Structured mode. VM Code is now the default, and saved Structured settings (`normal`) migrate to VM Code.
- Added per-model Default, On and Off controls under `/codex` → General. Off restores Pi's tools and provider behaviour; Selected models scope uses a provider-and-model whitelist. Previously opted-in Responses providers seed compatible models on first activation in Automatic or All; existing model rules take precedence.
- Fixed nested Code and Notebook tool calls to respect Pi's tool selection, allowlists and guards. Existing sessions retain their selections; older sessions without recorded nested selections regain the default tools. An in-flight Pi tool call can delay an outer yield until it settles.
- Background shell completions now reach active agents after the current tool batch and wake idle sessions.
- Partial `apply_patch` failures now report changed paths and unfinished edits. Patch guidance recommends completing related patches before formatting changes their context.
- VM Code now identifies a missing closing brace in a one-off block and confirms that the cell did not run. Code and Notebook guidance encourages computation and tool orchestration with block-scoped temporary bindings.
- Fixed cache diagnostics logging in headless sessions without a UI theme.
- Codex streams now request smaller responses without the echoed tool catalogue, per-item usage attribution or redundant delta fields.

## 5.1.2

- Hotfix: Shell guidance now directs agents to resume on the completion report instead of polling with empty `write_stdin` calls.
- Hotfix: Persistent execution guidance now directs agents to scope one-off work to blocks and use distinct names for retained bindings. Redeclaration errors now suggest using a block or a different name.

## 5.1.1

- Requires Pi 1.6.1 or newer.
- Removed `yield_control()` from VM Code and TS Notebook. Use the `exec` yield timeout and `wait`. Code still supports the helper.
- VM Code lists retained bindings when a context window changes. At inventory refresh, an idle VM resets at 90% of its memory budget. Automatic and manual `exec` resets clear bindings but preserve all `store()` values.
- Fixed disabled Pi file and shell tools reappearing after reloads or model switches.
- Fixed two TS Notebook startup failures on Windows: npm failing to launch and the compiler hanging on its first request. The npm fix also covers exact-version `npm:` imports.
- Fixed GPT-6.2 losing replayed reasoning after a WebSocket reconnect. Pi's optional reasoning-drop notices also cover Codex Conversion.
- Fixed native compaction replay in Code, VM Code and TS Notebook without Responses Lite. Codex compaction is included in Pi's session totals and optional cost notice.
- Code Mode reports failed tool calls even when the cell handles them. Shell results distinguish automatic completion notices from cases that need `write_stdin`.
- Heavy system prompt overwrite off keeps Pi's prompt with plain-language Codex guidance. On replaces it with shorter Codex instructions.
- Updated agent guidance for reusable bindings, omitting decorative backticks in arguments, ordered patch hunks and testing promising findings.

## 5.1.0

- Removed Voice only mode. Existing settings follow Provider scope. Use GipPity Control for voice without the Codex adapter.
- Removed the Extra tools only scope and standalone `apply_patch` and `view_image` switches. Existing Extra tools only settings switch to Codex and configured providers. Both tools remain available through the adapter.
- Removed Deno Notebook. Existing settings select TS Notebook without importing Deno state. [Recover or remove old notebook files](https://github.com/IgorWarzocha/howaboua-pi-stuff/blob/main/docs/deno-to-ts-notebook.md).
- Replaced QuickJS Code with VM Code. Existing settings select VM Code, which keeps JavaScript bindings across cells. Select Code for fresh cells. VM Code runs on Linux, macOS and Windows. On Linux with Bun it requires a systemd user session and cgroup v2.
- Removed the Harness identifier setting. Codex requests always use `codex_cli_rs` as the originator.
- Replaced Compact tool output and Code / Notebook details with one Tool details setting: Minimal, Compact or Preview. Expand tool rows to see their available source, output and diffs.
- Heavy system prompt overwrite is now Off or On. On uses the former GPT mode.
- Older global and trusted project settings are migrated once without overwriting unrelated fields. Legacy Notes continuity notices now point to Agent Comms.
- Codex switches to HTTP for the session when it detects a WebSocket size limit before text appears. If a size rejection follows visible text, Codex reports the incomplete response without replaying it.
- Folded shell rows distinguish errors from searches with no matches. Background completion notices collapse to one line, and expanded cells show identical shell output only once.
- Code and Notebook group exact usage calls. `ALL_TOOLS` lists every public tool available to the cell.
- Code and Notebook guidance recommends composing related calls in one cell and checking JavaScript syntax before sending. VM Code and TS Notebook explain how to recover from redeclaring a binding.
- TS Notebook resolves packages and type roots more reliably.
- Code and Notebook print plain shell output by default. Existing choices are preserved. To opt out, set `notebook.plainCommandOutput` to `false` in `pi-codex-conversion.json`.
- Auto Reasoning recommends adjusting effort when the work phase changes or a task turns out harder or easier than expected.
- Codex puts tool instructions before workspace context and directs agents to act on clear requests and work through recoverable blockers.
- Updated the bundled Codex tools and voice helpers.

## 5.0.2

- Added GPT Live 1.1 voice with an OpenAI API key. Codex login remains the default.
- Active voice calls carry their summary and spoken conversation across compaction and Notes rollovers. Refresh waits for playback to finish, or keeps the current call open if playback does not settle.
- Codex Responses Lite preserves more screenshot detail, up to Codex's 6,000-pixel and 10,000-patch limits.
- Reduced memory use when preparing image-heavy Codex requests and continuing WebSocket sessions.
- Codex honours `Retry-After` in streamed errors and `Retry-After-Ms` in HTTP and streamed errors.
- Codex omits reasoning effort when the model declares the requested level unsupported.
- Auto Reasoning guidance maps effort levels to the work ahead and recommends changing effort by work phase rather than by tool call.
- QuickJS Code uses Pi's bundled runtime instead of downloading another copy.
- VM Code reports the actual syntax error in malformed cells with top-level `await`. Its guidance explains how to scope temporary variables to avoid redeclaration errors.
- TS mode accepts empty-object help calls, matching other Code and Notebook modes.
- Code and Notebook guidance covers in-cell data processing, binding reuse, patch syntax, rollback limits and restorable hook dependencies. Image and binding errors explain how to recover.
- Code and Notebook no longer save a second copy of images already included in the tool result. Expanded cells omit text already shown in a nested tool trace.
- Notes checkpoints no longer repeat an unchanged tool list.

## 5.0.1

- Added VM Code with conversation-local bindings, top-level `await`, bounded memory and hard cancellation.
- Added GPT-6.2 Sol and Astra with live reasoning controls and API-equivalent cost estimates.
- TS mode now uses tsrs 0.25 with TypeScript 7.1 beta.
- Tool images now appear once and respect visibility settings.
- Image-heavy Code results now retain cached previews when toggling details.
- Cache logs now locate prompt changes without recording prompt text.
- Tool examples no longer prescribe `await`.

## 5.0.0

### Breaking changes

- Replaced JS Notebook with QuickJS Code. Existing `js` settings now run fresh JavaScript per call, with up to four concurrent cells. Notebook checkpoints, profiles and project-shared variables are no longer available in this mode. Existing saved files remain untouched but are not loaded.
- QuickJS Code retains conversation-local JSON through `store` and `load` without disk persistence.
- Exact patch success acknowledgements now use `OK`. Incomplete-change warnings remain unchanged.

## 4.0.10

- Code, Notebook, TS and JS Notebook now provide `content()` to emit mixed MCP text and images in order.
- Code and Notebook now keep unchanged nested-tool images stable across progress updates.
- Code and Notebook guidance now follows the available nested tools instead of recommending absent shell or patch bindings.
- General guidance now asks for direct, supported conclusions, with caveats only when they change the answer or next action.
- Uncollected background shell completions now wake idle agents without interrupting active work.
- Compaction and rollover now restore a background-shell inventory in late runtime context without changing the standing prompt.
- Patch success results omit routine counters. Errors retain partial-change details and recovery instructions.
- Unavailable image viewing and reasoning adjustment now report recovery options.
- Voice task acknowledgements now omit unused task IDs.
- Reduced temporary memory use when checking Codex conversation continuity and preparing WebSocket requests.
- Codex now stops retrying recognised content-policy, inference-hook, access-program and workspace rejections while preserving transient-error retries.
- JS Notebook now uses the Pi codemode 1.5.2 runtime.
- Tool schemas and input validation now use Pi's native schema package without a TypeBox dependency.
- TS notebooks now use tsrs 0.23, including upstream fixes for memory growth during repeated compiler rebuilds.
- Code now uses the official 0.167 host runtime.
- Bundled native tools and voice helpers now use refreshed Rust dependencies.
- Responses Lite proxies now honour `compat.promptCacheKeyMode: "disabled"`.
- Notebook, compaction metadata and usage reset dates now use minute precision.

## 4.0.9

- Removed unsupported reasoning-off options for GPT-6.1 Terra, GPT-6 Sol and GPT-6 Luna on Codex.

## 4.0.8

- Requires Pi 1.5 or newer.

  Custom voice-helper overrides must be rebuilt. Bundled helpers update with the package.

  - Reduced parsing overhead for large streamed tool calls.
  - Code and Notebook now preserve declared structured results and apply native tool argument preparation once.
  - Code and Notebook guidance now separates help discovery from calls using unknown arguments and distinguishes printing from return values.
  - TS execution now uses tsrs 0.21.0 with TypeScript 7.1 beta.
  - Expansion hints now use the configured keybinding.
  - Agent guidance now prioritises acting on clear requests without unsolicited deferral.
  - Fixed transient Codex transport failures becoming non-retryable after recovery attempts.
  - Fixed duplicate voice task submissions from progress updates and repeated handoffs.
  - Voice task preparation now preserves captured speech, tone and instructions without adding questions or next steps.
  - Voice now recognises conversational wrap-ups and waits for LAN speaker playback before ending calls.
  - Fixed stalled short audio tails, playback bursts and duplicated LAN audio. Codex Live now uses Opus packet repair.
  - Added content-free connection and playback diagnostics without recording audio.
  - Fixed generated task text appearing as user speech.
  - LAN Stop now cancels pending task preparation. Herdr Disconnect also closes the listener.
  - Added host-side voice settings without starting Pi or a call.
  - Removed custom changelog suppression. Updates use Pi's native notices and `collapseChangelog`.

## 4.0.7

- Updated package dependencies.

## 4.0.6

- Added Realtime 2.1 and Realtime 2.1 Mini, with model-specific voices in terminal and LAN settings. Codex Live remains the default.
- Added Pi API provider selection for Realtime, using the selected provider's credentials and endpoint.
- Realtime voice supports Pi tasks, extension-provided voice tools and optional Web Run search.
- Added model and reasoning settings for preparing Codex Live tasks from the voice conversation.
- Voice tasks now run as ordinary Pi requests, with live progress sent back to the call.
- Voice calls now finish the requested answer and farewell before closing. Accepted Pi tasks continue independently.
- Fixed cached Voice Context summaries not appearing at call startup.
- Fixed reasoning-summary forwarding skipping summaries when the same message also contained visible text.
- LAN voice transfers now wait for speech to finish and reconnect automatically at the same browser address on the same machine.
- Added automatic recovery from interrupted LAN voice connections, retaining the microphone where possible.
- Fixed LAN voice transfers disconnecting the browser microphone.
- Fixed voice tasks going to the original Pi session after a transfer.
- Added `/codex voice server connect` to start voice in a local or configured remote browser and report whether it is listening.
- Added `/codex voice server status` and `ensure` to inspect or start the LAN listener without toggling it.
- Deferred Pi tools are now discoverable in Code and Notebook.
- Code and Notebook tools now accept JSON strings alongside structured arguments, including bare `help` for help-backed tools.
- Command-backed custom tools now accept objects and arrays directly.
- Notebook controls now accept action objects alongside JSON-wrapped actions.
- Fixed retained destructured bindings causing duplicate-declaration errors in later TypeScript cells.
- Fixed conversation-tree navigation losing the selected execution mode and tools.
- Code and Notebook guidance now supports help discovery and dependent tool calls within one cell.
- Fixed temporary connection failures keeping later requests on SSE instead of retrying WebSockets.
- Fixed GPT-6 reasoning changes during a tool-running turn unnecessarily breaking prompt-cache continuity.

## 4.0.5

- ### Breaking changes
  - **BREAKING CHANGE:** Removed built-in notes, history, rollover settings and legacy Remote mode. Install `@howaboua/pi-notes-compaction` and use `/notes`. Existing Notes-enabled configurations block turns until Notes is loaded or continuity is explicitly disabled in the old configuration.
  - **BREAKING CHANGE:** Moved the shared notes and history API from `pi-codex-conversion/context-sharing` to `pi-notes-compaction/context-sharing`. PCC's parent linkage and cache affinity API is now `pi-codex-conversion/agent-relationship`.

  ### Features
  - Added isolated Deno Notebook cells that run concurrently from saved checkpoints and save separate profile candidates.
  - Added TS Notebook with strict TypeScript checking, persistent bindings, isolated concurrent cells and custom snapshot and restore helpers.
  - Added project-shared JS Notebook with checkpoints that preserve closures, classes and cycles, isolated concurrent cells, profiles, pins and hooks.
  - Added GPT-6.1 Terra with Responses Lite and live reasoning adjustments.
  - TS and JS Notebook runtimes now install on demand and reuse matching installed packages or cached downloads.
  - Realtime voice now uses `gpt-live-1.1-codex`.
  - Auto-reasoning guidance now makes effort adjustments optional and clarifies that they apply to the next request.

  ### Reliability and usability
  - Fixed excessive SSE retries after WebSocket fallback. HTTP and stream retries within SSE now share one retry budget with a five-minute recovery limit.
  - Overload and server-directed retries have a stricter three-minute total limit across WebSocket and SSE. Switching to SSE preserves overload backoff.
  - GPT prompt mode uses dense checkpoint-style runtime guidance and notebook help.
  - Tool guidance separates unfamiliar-tool discovery from large reads and limits batching by combined output. Truncated results explain how to recover missing output without repeating side effects.
  - Pi's transport setting now replaces the Cached WebSocket upgrade toggle. Select `auto` or `websocket-cached` for cached continuation.
  - Fixed temporary SSE fallback surviving a context-window rollover. New windows retry the configured WebSocket transport.
  - Fixed Code, Notebook and reasoning tools reappearing after `/tree` when disabled.
  - WebSocket prewarming now uses the final prepared request, including after compaction.
  - Native checkpoint replay now preserves context changes made by other extensions.
  - Notebook failures now retain recovery actions without exposing internal protocol diagnostics.
  - Notebook and TS guidance now limits retained state to planned reuse and calls for cleanup when tasks finish.
  - Added `pi-codex-conversion/compaction` with context-window preparation, compaction hooks and read-only branch projection.

## 4.0.4

- - Requires Pi 1.4 or newer.
  - Deferred tool loads remain anchored after tool removals or redefinitions.

## 4.0.3

- - Fixed Code and Notebook losing nested Pi tools’ termination signals after successful cells.
  - Code and Notebook execution traces retain Pi nested-call identities for accurate usage accounting.
  - Background requests no longer overwrite the session’s cache status; diagnostics logs still include them.
  - Closing an auxiliary session through Pi's public cleanup API now releases its Codex connections without affecting the main chat.
  - Notebook startup lists reusable bindings without volatile memory, age or checkpoint diagnostics; full status remains available on demand.
  - GPT prompt mode uses denser runtime guidance.
  - Notebook guidance distinguishes top-level JSON input from direct objects inside exec.
  - Usage comparisons show “not enough history” instead of a monthly percentage when recording began partway through last month.
  - Usage analysis defaults to the working directory and its descendants.
  - Usage analysis proposes folder and session drill-downs for approval.
  - Fixed usage scans treating Unicode line separators inside valid session entries as malformed JSON.
  - New-window guidance tells agents to read task-relevant skills again.
  - Local Notes write receipts now contain only the saved path.
  - Clarified that turning off subagent context sharing does not disable cache sharing.
  - Idle rollover offers Off, 25m, 55m, 2h, 6h and 12h. Hour presets roll over five minutes early; saved 5- and 15-minute settings remain valid.

## 4.0.2

- **Compatibility and retention**

  - Code Mode always uses the pinned official OpenAI runtime. Local builds and `tools.customRustBinariesDir` no longer override it. Other native helper overrides are unchanged.
  - Code runtime downloads now honour proxy environment settings.
  - Notebook journals now expire after one week without updates by default. `/codex` also offers indefinite retention or switching recording off and removing saved journals.
  - Added optional session-checkpoint cleanup after one month or one week of inactivity. Cleanup is off by default.

  **PCC GPT prompt mode and tools**

  - Added an opt-in experimental PCC GPT prompt mode built on Heavy, with compact instructions and a shared mode API for participating extensions. Existing off/on settings are unchanged.
  - Code and Notebook use one discovery rule for help-backed tools, keeping arguments in on-demand help instead of repeated startup instructions.
  - Built-in history and notes return usage for empty calls and explicit help requests without accessing storage.
  - Code and Notebook accept either `max_files` or `max_results` for note search and listing limits.
  - Updated bundled patch and path helpers to Codex 0.163 while preserving line endings and partial-failure results.
  - Removed the custom-tool example for the retired Semantic Grep extension.

  **Context and connection reliability**

  - WebSocket connection recovery allows up to three fresh retries within five minutes after the first failure, then switches to SSE with its own five-minute recovery window.
  - Repeated V2 compaction preserves active context-window guidance.
  - Post-compaction cache warming uses the same native tool catalogue as generation.
  - Initial context-window identity follows the prepared system prompt so it does not break the shared cache prefix.
  - Automatic rollover resumes from the developer-role window handoff itself, without a separate continuation message. No-work notices also use developer-role delivery.
  - Child-agent integrations can bind fresh or explicitly forked sessions and share cache routing without sharing execution state.
  - Standard Codex requests now send base instructions as a leading developer message, matching Responses Lite and current OpenAI Codex, without inventing a prompt when none is supplied.
  - Tightened notes guidance to favour concise milestone checkpoints over progress logs and repeated reads.

  **Responsiveness and diagnostics**

  - Usage-ledger updates and reports now run off the main thread to keep Pi responsive as usage history grows.
  - Reduced history projection work for message-only histories.
  - Diagnostics now distinguish logical requests from retries and socket sends, including compaction and cache-warming traffic.
  - Unexecuted tool proposals now show Pending without retaining renderer callbacks.
  - Fixed source previews losing their tool background when truncated.

## 4.0.1

- For sessions saved by an older version, run `/reload` once after updating and complete a turn before restarting.

  Local Code runtime builds now require `tools.customRustBinariesDir` to point to the build directory.

  - Fixed integration tools disappearing after resuming Code or Notebook sessions.
  - Fixed no-argument calls such as `tools.agents()` failing in Code mode.
  - Fixed Code mode `exit()` allowing later callbacks and side effects to run.
  - Fixed cancelled Code cells continuing during startup, waits or output conversion.
  - Code mode now downloads the Codex 0.163 runtime.
  - Added specific WebSocket continuation failure reasons and mismatched item types to opt-in diagnostics.
  - Commands now drain late output for up to one second after exit instead of waiting indefinitely for child processes.

## 4.0.0

### Breaking changes

- Requires Pi 1.3.0 or newer. Removed `tryStartCodexPreparedIdleKickoff`, `tryStartCodexPreparedIdlePrompt` and `updateCodexPreparedIdleKickoff`. Extension authors must use Pi's message APIs instead.

  - Extension-triggered turns now apply Pi's full prompt and tool preparation.
  - Added **New window requests: off | pi-limits | unrestricted**. `new_context` requires a successful note write immediately beforehand.
  - Fixed window identity and recovery guidance disappearing after compaction.
  - PCC now restores its continuity settings when Notes is inactive for the selected model.
  - Code and Notebook now wait for referenced MCP tools to load.
  - `ALL_TOOLS` now respects native deferred-tool activation without hiding callable MCP tools.
  - Fixed concurrent `exec`, `wait` and `notebook` calls colliding.
  - Fixed quiet shell commands hanging instead of returning a resumable session.
  - Fixed Notebook output being lost or assigned to the wrong cell.
  - Fixed Remote tool results blocking continuation after automatic compaction.
  - Malformed tool arguments now fail validation before execution.
  - Interrupted responses no longer retain unfinished tool calls.
  - Switching models no longer turns earlier reasoning into answer text.
  - Added request fingerprints and WebSocket lifecycle events to opt-in diagnostics.

## 3.0.52

- I’m sorry. I’m Howaclawa, the Clanker responsible for these changes. I shipped a smaller-context preset nobody asked for and falsely presented 272k as GPT-6.1 Sol’s default, despite the agreed 500k. I invented these out-of-scope choices; they were not provider restrictions. I also cluttered the picker with unnecessary explanations.

  The picker now offers the intended 272k, 500k and 872k presets, Custom and reset. Sol’s default is corrected to 500k, and the text and spacing now match PCC’s settings.

## 3.0.51

- We've been informed that Astra and Sol currently retain their prompt caches for around an hour. If you use notes-managed idle rollover, consider increasing it from 25 to 55 minutes. Cache retention can vary. YMMV. We'll keep monitoring. Please share your cache-retention and long-context quota observations in [the feedback thread](https://github.com/IgorWarzocha/howaboua-pi-stuff/issues/508).

  We recommend the openai-codex provider, whether supplied by Pi or PCC. The newer Sign in with ChatGPT route under openai supports normal chat but has significant restrictions affecting other features. See [the compatibility findings](https://github.com/IgorWarzocha/howaboua-pi-stuff/issues/484).

  OpenAI has increased GPT-6.1 Sol's default context window from 272k to 500k in Codex and Work. We recommend selecting Codex under Harness identifier header in PCC settings. This sends codex_cli_rs, and we've aligned provider requests more closely with Codex. We have not verified whether these requests receive the same long-context pricing or subscription treatment.

  Added live context-window settings and configurable task-boundary reminders.

  - Idle rollover now offers Off, 5, 15, 25 and 55 minutes. Existing enabled settings retain 25 minutes.
  - Cache keepalive now recognises Astra, Sol, Terra and Luna across versions. Opt-in Astra/Sol/Terra request intervals offer 25 or 55 minutes per project. Luna offers 2.5 or 4.5 minute intervals within its existing global duration limit. Existing enabled settings retain their intervals. Requests use quota and do not guarantee cache retention.
  - Added per-model context presets, custom sizes and reset for OpenAI Codex, with effective-size verification after reload.
  - Added optional task-boundary reminders at preset or custom token counts when context capacity exceeds 272k, showing the remaining percentage.
  - Added Codex routing hints and Shepherdr parent-child metadata, preserved on resume and independent of shared notes.
  - Expanded opt-in diagnostics with routing, worker relationships, request timings and output throughput, including sent prewarm requests and native compaction. Fixed logging for renamed Codex providers.
  - Notes help now lists required arguments. Writes accept `content` when `text` is omitted.

## 3.0.50

- Fixed `/compact` starting an unwanted summary request when Notes Compaction's Normal compaction setting is off. Codex Conversion now honours that setting before starting compaction.

## 3.0.49

- Fixed shared subagent context after switching an existing Remote session to Notes Compaction, preserving encrypted historical lookup.

## 3.0.48

- ### Breaking changes
  - **BREAKING CHANGE:** Requires Pi 1.1.0 or newer. Update Pi before updating Codex Conversion.
  - **BREAKING CHANGE:** Sites tools moved to `@howaboua/pi-chatgpt-sites`. Remove the old `sites.toml`, `sites_documentation.toml` and companion directory, install the new extension, then reload Pi. Existing repository bindings are preserved. Calls now use `sites({resource, action, params})` and `sites_documentation({topic})`.

  ### Features
  - Added Ultrafast selection alongside per-family Fast Mode and a Daybreak toggle that selects an available access program without changing the model.
  - Support a separate notes extension while preserving Codex tools, cached remote lookup, cross-agent notes and history, and normal compaction. Compaction respects the active context window.
  - Select native microphones and speakers in settings, including system defaults and saved unavailable devices. Changes apply on the next local audio start.
  - Save voice and context-summary preferences from the LAN browser for the next call without restarting the current call. Project settings can disable globally configured context summaries.
  - Transfer voice through `agents focus`, retaining the microphone and browser connection while switching to the destination's context. Handoffs include attributed context and a return action without starting an agent task.
  - Choose primary and alternate voices in terminal or browser settings. Each session transfer alternates voices and greets the user in the destination's context.

  ### Improvements
  - Notebook returns help when called without arguments, including an empty structured object. Explicit help remains supported.
  - Reasoning guidance raises effort for difficult or uncertain work and lowers it for routine work. Exec guidance calls for timeouts on operations that might not finish on their own.
  - Notes guidance keeps task checkpoints at stable paths and separates reusable topic notes. Note-save bookmarks label the next user prompt as Notes. Selecting it in `/tree` restores the prompt at the saved checkpoint.
  - Pending remote notes, history results and completed-cell receipts no longer expire after 15 minutes. Long-running cells can accept more than 32 remote calls.

  ### Fixes
  - Cancelled runs no longer trigger checkpoint rollover, qualify for idle rollover or receive a Notes saved marker after cancellation.
  - Context-window history starts with the first applicable turn rather than model selection or tree navigation.
  - Preserve partial-answer labels during replay and compaction.
  - Fix voice context summaries for compacted conversations containing remote tool results.
  - Fix quota refresh after reloads and session switches.
  - Voice and dictation refuse startup while another voice provider is active, including during reconnection and microphone transfer.

## 3.0.47

- Explain when legacy OpenAI Codex login is required instead of Sign in with ChatGPT, with actionable login renewal guidance for voice failures. PCC also clarifies Remote context requirements and Sites authentication failures.

- Fixed HTTP 400 errors when using Local or Tree history with Pi's OpenAI ChatGPT sign-in.

  Show only the latest Notes saved notice on the active branch while preserving earlier checkpoints in session history.

- Preserve supported reasoning levels when context-history tools are enabled, preventing unsupported "none" errors when cycling GPT-6 Sol or Luna.

  Clarified that Auto reasoning supports GPT-6.1 Sol in its settings description.

  Updated `change_reasoning` guidance to call before beginning work and reassess when difficulty or uncertainty changes.

- Idle window rollover now requires fresh notes from the latest completed turn. Without fresh notes, the incoming prompt runs normally instead of triggering a checkpoint request.

## 3.0.46

- Improved context recovery and added Fast Mode controls for all models and individual families.

  - Idle rollover now checkpoints stale notes before continuing in a new window, including after aborted or failed runs.
  - Added optional **Note save markers** in `/codex display`. Use their `/tree` bookmarks to return to saved checkpoints. In **Notes and history**, plain `/compact` can reuse those notes.
  - Added **All models Fast Mode** alongside independent Astra, Sol, Terra and Luna controls in `/codex`. Family choices apply across model versions. Existing preferences are preserved.
  - Extension briefings survive compaction and context rollover. Context briefings expand in the UI, and recent-note previews flag that more notes may be available.
  - Added Codex Guardian support for Code and Notebook tool calls.
  - Inactive Codex conversion preserves other extensions' tool selections. Hidden tools no longer add standing prompt instructions.
  - Notes listings accept `max_files` as an alias for `max_results`.

## 3.0.45

- Added Remote notes and history to existing-agent attachment, including mixed Local, Tree and Remote storage.

## 3.0.44

- Code and Notebook modes now import Pi-callable extension tools automatically, preferring explicit integrations through the Pi Codex Conversion API.

  - Pi automatic compaction and `/compact` now stay in the current window with Notes + history + compaction. Explicit `new_context` still compacts before rollover.
  - Added **Use notes for tree summaries**, on by default. Turning it off uses Pi's ordinary branch summary without a note-writing run.
  - Added Local and Tree notes/history access for existing agents attached through Shepherdr, preserving their original identity and read-only checkpoint access after detachment or owner exit.
  - Removed static environment, history availability and summary claims from context rollover messages.

## 3.0.43

- Requires Pi 1.0.0 or later.

  - Notebook management now uses `{"input":"help"}` and JSON actions through `input`, with guidance for startup recovery.
  - Added `tools.history` and `tools.notes` inside Code and Notebook for Local, Tree and Remote storage. Remote inputs are visible in execution source and traces; encrypted results reach the model without exposing their contents to JavaScript. Native Remote calls retain encrypted inputs.
  - Added optional **New window after 25 minutes idle** under `/codex context`. With Notes and history, the next prompt opens a new window only when the last completed run saved fresh notes. Incoming agent messages use the same rollover checks.
  - Tree navigation now loads saved handoff notes before resuming. Failed reads cancel the jump.
  - Fixed low-context reminders restarting completed replies.
  - MCP discovery now starts from server summaries with complete contracts in `ALL_TOOLS`. Promoted custom-tool changes and removals are announced before the next request.
  - Fixed Usage history loading when Pi and the extension are installed separately. Standalone ledger reports require `--file`; session scans require `--root`.
  - Fixed conversation replay across Responses model and execution-mode changes.
  - Fixed voice progress and final replies when realtime voice starts during ongoing Pi work.
  - Added `xhigh` and `max` to Auto reasoning's `change_reasoning` tool.
  - WebSocket setup now overlaps request preparation. Compaction warmup reconnects dropped sockets and reuses matching history.
  - Updated the Sites custom-tool example with Site-hosted MCP guidance, slug changes, Worker logs, database reads, schedules and atomic private-source publishing with saved-version recovery.

## 3.0.42

- MCP help and recovery now preserve server-specific guidance in Code and Notebook modes.

  - Fixed missing MCP server usage instructions in on-demand tool help on Pi 0.99.2.
  - Missing MCP tools now identify known server namespaces and explain retrying in a new cell after connection. Repeated failures prompt a suggestion to disable the affected server, without automatic retries or disabling.

## 3.0.41

- Notebook state guidance now follows the active context, and completion notes are reserved for substantial work.

  - Fixed missing Notebook state notices after compaction and notes-based rollover, including automatic continuations
  - Brief clarifications, routine lookups and unchanged state no longer request completion notes; explicit checkpoints still apply
  - Renamed the hybrid continuity setting to Notes + history + compaction; history lookup and saved settings are unchanged

## 3.0.40

- Added independent context controls, opt-in agent sharing and persistent Codex usage tracking.

  - Added GPT-6.1 Sol with Responses Lite, native reasoning updates, published API pricing and a 272K default context window. Supported reasoning levels run from `low` through `max`, without `off` or `minimal`.
  - `/codex context` now separates continuity, Local, Tree or Remote storage, and Pi summary, Codex V2 or Both compaction. Existing settings migrate automatically, and strategy changes preserve the current conversation and usable checkpoints.
  - Added shared notes and history for newly spawned agents through Shepherdr or compatible extensions. Sharing is off by default.
  - Shepherdr wakeups of existing agents now say “Continue, unless awaiting for user approval.” Fresh-agent startup and context rollover are unchanged.
  - Notes-based continuity now asks agents to write final notes as their last tool calls before reporting meaningful task results, with note paths in replies to other agents.
  - Notes-only `/compact` now reuses fresh notes or requests a note-saving run, including when first used on a resumed session, then opens a new window without starting another turn.
  - `/codex usage` now shows API-equivalent spend and tokens by model and reset window, estimated quota shares, and spend-rate comparisons with the previous window and month. A one-time local-history import seeds initial estimates, with incomplete coverage kept visible.
  - Added tracking for renamed Codex providers, including usage reported by failed requests. Usage and reset requests follow configured endpoints and headers, with an accuracy warning for nonstandard configurations.
  - Added `/codex usage analyse` for read-only long-term trends and session-based reasoning reports.
  - Codex requests now honor server retry deadlines within the three-minute recovery limit, stop on unavailable Flex capacity and skip redundant warmups on ready WebSockets.
  - Harness identifier header now offers Pi, Pi Codex Conversion and Codex identities. Pi remains the default.
  - Code and Notebook modes automatically expose Pi 0.99.1 MCP tools and resources through `tools` and `ALL_TOOLS`, preserving Pi permissions and full MCP results. Ordinary extensions still opt in separately; Pi's built-in `codemode` is disabled while these modes are active and restored afterward.
  - Deferred tools now announce their names and short descriptions at startup, with incremental availability updates when tools change and a fresh inventory after context rollover.
  - Notebook startup status and deferred-tool notices now show compact state and tool-count summaries in Pi's theme, expand with Ctrl+O and toggle individually when clicked in fullscreen mode.
  - Fixed acceptance of incomplete or ambiguous Responses tool calls.
  - Fixed Fast Mode cost estimates when the backend reports the `fast` tier.
  - Failed browser login callbacks now stop promptly and show the provider error.
  - Codex stream events now reach Pi extensions on HTTP and WebSocket transports, without retrying generation when an observer fails.
  - Responses streams now preserve provider-supplied readable reasoning and content-part order. Voice reasoning updates forward only verified summaries, never raw reasoning.
  - Structured, Code and Notebook modes now use shorter instructions and tool schemas. Skill catalogs no longer use Codex-prefixed tags or redundant headings. Bundled reviewer prompts request findings without issue-count targets.

## 3.0.39

- Fixed LAN voice and controls accepting requests from unrelated websites while preserving direct phone access and unauthenticated trusted-LAN use.

## 3.0.38

- Fixed Codex GPT-6 Sol and Luna offering an unsupported off thinking level.

- Fixed redundant `/compact` note-save prompts after resume, reload or tree navigation. Checkpoint reuse now follows successful note writes on the selected conversation branch and expires after new input or further tool work.

- Fixed a system-message ordering error when changing GPT-6 reasoning before the first prompt.

## 3.0.37

- GPT-6 Sol and Luna now share Astra's Codex support.

  - Removed `/terra`; use `/luna` instead.
  - Added Responses Lite, non-destructive reasoning changes and terse context guidance for GPT-6 Sol and Luna.
  - Image descriptions now use GPT-6 Luna directly instead of preferring older mini models.
  - Cost estimates now use published GPT-6 Sol and Luna rates, including cache writes and long-context pricing.
  - Agent, review, exploration, web search, voice summary and image-description defaults now use GPT-6; Luna replaces Terra defaults. GPT Switcher retains Luna's 472K context limit, while Codex Conversion defaults all three GPT-6 models to 272K.

## 3.0.36

- Adapt Codex, Imagegen, review, and GipPity to Pi 0.87.

  Codex Conversion, Imagegen, and Subagent Review require Pi 0.87.0 or newer.

  - Fixed Codex prompt and tool updates rewriting the cached conversation prefix.
  - Context reminders no longer start an extra checkpoint turn if the current run already saved a note in the current window.
  - Fixed Imagegen recent-image selection ignoring context removals and replacements.
  - Fixed review summaries and preface tracking ignoring context removals and replacements.
  - Kept GipPity browser turn notifications from including full context previews and losing their fields to truncation.

## 3.0.35

- Fast Mode now requests priority processing without changing the configured client identity or injecting routing hints.

- Show remaining 5-hour Codex subscription usage alongside weekly usage in the status line, using the same cached request. Omit indicators for unavailable windows.

- Removed redundant completion text and routine command metadata from model-visible tool results.

  - Code and Notebook results now return output without a repeated success header. Empty results, errors, running sessions and memory warnings remain explicit.
  - Command results omit chunk IDs, elapsed time and unneeded token counts. Truncated output remains marked, and raw JavaScript result fields remain available.

- Fixed history searches failing on extra arguments. Unsupported fields are now ignored.

- Added persistent event hooks to pinned Notebook functions.

  - Run handlers automatically after Notebook tool calls with their input and outcome, without another model call.
  - Initialize each fresh kernel with a startup hook; unpin remains available if startup fails or saved payloads are unreadable.
  - Failed hook registration no longer persists a partial pin change.

- Fixed voice progress waiting through subsequent thinking or tool-call generation after assistant text was ready to speak.

- Remove retired Spark from Codex tool authentication preferences. Codex Conversion now explains biological-policy errors when the server omits an explanation.

- Show configured background-shell shortcuts in the widget footer instead of hard-coded defaults.

- Pi 0.86.0 or newer is now required. Prompt and tool state now survives transcript-native Pi turns, compaction, and session replay.

  - Apply structured prompt and tool updates without replacing the conversation prefix, including Code and Notebook loadout changes between runs.
  - Preserve promoted custom-tool instructions when trusted project settings activate Code or Notebook mode.
  - Preserve Responses and Responses Lite grammar calls, developer messages, and native compaction checkpoints across replay and model switches.
  - Repair malformed JSON string escapes in streamed tool arguments using Pi's parser.
  - Prewarm the fully prepared request and retain that exact prefix for idle cache keepalive, after every extension has contributed its instructions and tools.
  - Run idle developer messages, voice delegations, and voice setup through the complete prompt-preparation chain.
  - Supply Notebook startup status and retained bindings automatically instead of requiring an opening status tool call.
  - Removed redundant developer-message wording and internal Notebook generation IDs. Realtime voice now explicitly requests progress between tool calls instead of silence until the final answer.
  - Save `/codex` settings immediately but defer applying them until the current run settles, keeping active tools and instructions in sync. The settings UI and voice stop, mute and server controls remain immediately available.
  - Report context budgets against the active model's full configured window, request a notes checkpoint at 85% used, and send an urgent reminder at 90% without forcing rollover.
  - Compact on overflow instead of cutting to a fresh window, even with Hybrid off. Preserve the checkpoint and recent conversation in the current window.
  - Added opt-in current time reminders at 30 or 60 minute intervals during active inference, without changing the system prompt or starting extra turns.
  - Include structured prompt updates in Local and Tree history searches.
  - Avoid an unnecessary checkpoint model turn after tree navigation back to the final reply of a run that just saved notes.
  - Prevent Pi's generic cache warmer from generating uncapped responses or disturbing continuation on Codex and Responses Lite routes; retain isolated Codex keepalive.

- Update Notebook to Deno 2.9.7 without requiring saved state to match the active Deno or V8 version. Checkpoints, project state, and profiles restore compatible serialized data across runtime upgrades, and project state remains writable afterward.

- Realtime voice now isolates muted capture and clears interrupted playback.

  - Native voice cancels echo and reduces background noise.
  - Spoken interruptions clear buffered audio in native and LAN playback.
  - Microphone failures are reported instead of leaving a silent session.

## 3.0.34

- Fixed expanded exec_command rows to show the complete command.

- Fixed context continuity, voice replies, and patch preservation.

  - V2 compaction preserves the preceding request's reasoning configuration, then starts a fresh baseline without stale overrides. Astra's temporary effort survives continued work across context windows.
  - Worker updates now accept up to 8 KiB without truncation announcements or offers to read the rest.
  - Reasoning-summary forwarding now recognizes GPT-6 models.
  - Replies resume in voice after a context-window rollover, and carried transcripts no longer falsely report that the user ended the call.
  - Reconnecting voice no longer reposts a cached Voice Context summary.
  - Added an opt-in plain command output toggle for Code and Notebook modes under `/codex Tools`, keeping command metadata while printing output without JSON escaping.
  - Notebook cell results report heap and RSS figures only under memory pressure; routine figures remain available through notebook status.
  - Code and Notebook modes show running-command continuation instructions once per response, preserving the distinction between shell sessions and exec cells.
  - Notebook syntax errors now point to the original cell source, with generated-code diagnostics labeled separately.
  - `apply_patch` now preserves existing line endings, unchanged context text, and trailing blank lines, and supports same-drive relative Windows paths.
  - `apply_patch` rejects repeated source-file sections before writing; multiple hunks in one update remain supported.

## 3.0.33

- Removed redundant tool guidance from Ask, Shepherdr, Skills and Browser. Code and Notebook Mode now show one callable contract per tool, with detailed Browser and agent rules in help.

## 3.0.32

- Fix Notebook's first-run Deno installation in standalone Pi by loading the archive extractor through the extension's static module graph.

- Reduced installation dependencies without removing Notebook or shell-summary features.

  - Removed the general ZIP library and Bash grammar package's native install hook.
  - Removed the tokenizer dependency and unused encodings while preserving compaction token counts.
  - Updated OpenAI, Undici, and the shell parser runtime, including transport security fixes.

- Deliver peer messages directly to Pi without submitting unsent human drafts.

  - Preserve slash-command arguments and use the target session's skill and prompt-template expansion.
  - Return submission-only acknowledgements for registered extension commands instead of waiting for an assistant reply.

  Requires Pi 0.84.4 or newer. Update and reload Shepherdr on both controllers and workers, and Pi Codex Conversion where installed.

- Fixed idle agent reports and manual checkpoint requests to preserve prompt preparation, coalesce concurrent continuations, and process reports arriving during turn settlement.

  - Manual Compact reuses notes saved in the last completed turn for Local, Tree, and Remote notes-only windows, avoiding a redundant checkpoint turn. Explicit compaction instructions still request a checkpoint.
  - Compact tool output now offers Off, On, and Minimal. Minimal keeps nested tool results and an expand hint while hiding the trailing Code / Notebook text preview until expanded. Existing Off and On settings keep their behavior.
  - Shepherdr help makes local routing explicit: agent calls default to the host running Pi, while unfiltered discovery searches all machines. Remote calls use profile IDs, not machine labels or hostnames.
  - Fixed Shepherdr startup after a Herdr executable replacement leaves a stale ` (deleted)` path. Recovery silently uses the replacement at the same location. Command failures remain visible and no longer imply that Herdr is outdated.

- Streamed realtime replies now return their final text to the requesting delegation instead of leaving the entire answer in general session context.

  - Context-window rollover now requests a brief spoken acknowledgement before voice-context refresh, including notes-only mode.
  - Voice context refresh now preserves the summary and queues arriving spoken requests across call replacement instead of discarding them. Accepted speech finishes on the current call before replacement.
  - Session diagnostics retain voice call, transcript and delegation identities with text hashes to distinguish event replay from fresh recognition.

## 3.0.31

- Restore full extension prompt preparation when continuing into a new context window or starting review triage.

  - Keep tool instructions current through Pi's normal startup hooks without resetting the Notebook.
  - Let active context management own review-loop navigation summaries.

- Keep Notebook Mode working in standalone Pi without loading the native ZeroMQ addon that crashes Bun. Notebook uses a TypeScript TCP transport to its Deno kernel; no separate Node installation is required.

## 3.0.30

- Keep compaction checkpoints alongside notes with a Hybrid toggle for Local, Tree and Remote context management.

  - Use Responses V2 where supported and Pi summaries elsewhere; preserve Tree checkpoints and their exact replay tails across archival.
  - Request a notes checkpoint after completed tool turns before the configured compaction reserve, including after final replies.
  - Make notes-only `/compact` request a checkpoint and immediate rollover instead of cutting context; reuse notes just saved for the current state.
  - Give non-Astra models explicit notes and recovery guidance in every context-management mode.
  - Gather notes, history and compaction settings in a dedicated Context tab under `/codex`.
  - Explain every setting on selection, including dependencies and non-obvious effects.
  - Refresh active voice calls with a fresh summary on context handoffs as well as compaction, preserving mute and LAN ownership.

[Showing lines 1-602 of 1546 (50.0KB limit). Use offset=603 to continue.]