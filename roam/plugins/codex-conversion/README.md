# PCC

Gives every model Codex's way of working: short bits of code that call its tools, patches instead of rewritten files, and a project notebook for scripts worth keeping.

```sh
pi-roam plugin install npm:@thelya/pi-roam-codex-conversion
```

PCC stands for Pi Codex Conversion. It works on its own with Pi Roam 1.11.0. This package retains the plugin ID `howaboua.pcc`; install only one copy.

## What you get

- **Cells.** The agent writes short TypeScript that calls its tools and keeps its variables. Ten steps can be one, and only the useful part of the output ends up in the chat.
- **PCC Notebook.** Scripts and values that every chat in a project shares.
- **Shell.** Commands can run in the background or wait for input. The agent hears when they finish.
- **Images, audio and video.** The `view_media` tool uses the session machine and its file permissions. Video and audio need `ffmpeg`. GPT-6.3 Astra with [Howaboua Codex](https://www.npmjs.com/package/@howaboua/pi-roam-codex-provider) and Gemini with [Howaboua Google](https://www.npmjs.com/package/@howaboua/pi-roam-google-interactions-provider-beta) can also listen.
- **Auto reasoning.** The agent can think harder when a task turns out to be hard. Your own level comes back afterwards.
- **Persistent.** Choose it in the thinking level menu and the agent keeps going until your goal is done. It can sleep while it waits. The renewable 24-hour work budget is not a deadline.
- **Short instructions.** Written in shorthand, so more of the context is yours.

Open **Steps** in the chat to see the code, the output and what went wrong.

`Move to: ./note.txt` on `note.txt` edits the file in place. A patch can change a regular file’s name from `note.txt` to `Note.txt`. Moves between a file and a symlink to it are rejected before writing.

## PCC Notebook

Use `.pi/notebook.ts` for scripts that every chat in this directory can use:

```ts
// Lists dependencies that aren't pinned to an exact version
async function findLoosePins() {
	const { output } = await tools.exec_command({ cmd: "cat package.json" });
	const deps = JSON.parse(output).dependencies ?? {};
	return Object.entries(deps).filter(([, version]) => /^[\^~]/.test(version));
}
```

Open **PCC Notebook** from the **+** menu to add, edit or delete scripts, or to ask the agent to run one. You can edit the file anywhere else too. Open chats pick up changes with their next cell.

The agent reads each script's name, arguments and the comment above it. It saves scripts of its own and repairs ones that stop working. If the file has a mistake, the pane shows it and the agent is told.

- Write functions, `const`, `let` and `class` at the top level. Types are optional and not checked. Imports don't work.
- `store()` and `load()` share `.pi/notebook.json` with chats using the same directory on the execution machine. A deletion with `store(key, undefined)` is visible on the next cell. Ordinary cell variables stay in the chat.
- Both files are plain text in your project. Commit them if you want to share them. **Don't put secrets in them.**

With the notebook off, `store()` and `load()` use a separate set of values for this chat. Switching it on or off never copies values between the two stores or resets ordinary cell variables. [The terminal](../../../pi/extensions/codex-conversion) works the same way.

## Settings

If yours differ from the recommended ones, **Use recommended settings** shows what would change before you apply it.

- **Run code in cells** and **PCC Notebook** turn either off. Without cells you get Roam's own tools back.
- **Model scope** chooses which models PCC works with. All of them, at first. You can also set single models.
- **Allow shell commands** takes the shell away from cells. The agent's other tools stay, so it isn't a lock.
- **Auto reasoning** and **Current time reminders** (every 60 minutes at first).
- **Image description fallback** has another model describe pictures to a model that can't see. Off at first, because it may cost extra.

## Good to know

- Commands don't survive a restart of the session's worker.
- The code of each cell stays visible in the chat, so keep passwords out of it.
- For nested `AGENTS.md` files, add [Nested AGENTS.md](https://www.npmjs.com/package/@howaboua/pi-roam-subdir-agents).
