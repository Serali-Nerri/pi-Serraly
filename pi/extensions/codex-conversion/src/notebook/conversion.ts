import { createHash } from "node:crypto";
import { access, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	getAgentDir,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { AdapterState } from "../adapter/activation/state.ts";
import { NOTEBOOK_DATA_FILE, NOTEBOOK_FILE } from "../shared/notebook-file.ts";
import { notebookIsOn } from "./project.ts";

const NOTICED = "pcc-notebook-noticed";

const exists = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	);

/** Where the notebooks before .pi/notebook.ts kept this project's work. */
async function oldNotebooks(
	cwd: string,
	formerProfile?: string,
): Promise<string[]> {
	const agentDir = getAgentDir();
	const hash = (text: string) =>
		createHash("sha256").update(text).digest("hex");
	const paths = [
		join(agentDir, "ts-state", "projects", hash(cwd)),
		join(agentDir, "psychoscript-notebook", hash(cwd).slice(0, 16)),
		join(agentDir, "named-notebooks", hash(await realpath(cwd))),
	];
	if (formerProfile) {
		const key = hash(`${cwd}\0${formerProfile}`).slice(0, 16);
		paths.push(join(agentDir, "psychoscript-notebook", key));
	}
	const found = await Promise.all(paths.map(exists));
	return paths.filter((_, i) => found[i]);
}

/** Says once per project that its old notebook can move. */
export async function noticeOldNotebook(
	ctx: ExtensionContext,
	state: Pick<AdapterState, "config" | "executionMode">,
): Promise<void> {
	if (!ctx.hasUI || !notebookIsOn(ctx, state)) return;
	if (await exists(join(ctx.cwd, NOTEBOOK_FILE))) return;
	const [folder] = await oldNotebooks(ctx.cwd);
	if (!folder || (await exists(join(folder, NOTICED)))) return;
	await writeFile(join(folder, NOTICED), "");
	ctx.ui.notify(
		"This project has an older notebook. /notebook convert asks the agent to move it to " +
			NOTEBOOK_FILE +
			".",
		"info",
	);
}

export async function conversionPrompt(
	cwd: string,
	formerProfile?: string,
): Promise<string> {
	const agentDir = getAgentDir();
	const found = await oldNotebooks(cwd, formerProfile);
	return `Move this project's old notebook into ${NOTEBOOK_FILE}.

What I want to keep: everything reusable [or name the helpers and data]

Where it is:
${found.length ? found.map((path) => "- " + path).join("\n") : "- No matching notebook found. Check this project’s sessions below for reusable cell source."}
- Profiles for every project: ${join(agentDir, "ts-state", "profiles")}
- Pi sessions, with the source of every cell: ${process.env["PI_CODING_AGENT_SESSION_DIR"] ?? join(agentDir, "sessions")}

How to read it:
- ts-state holds .bin files written with Node's v8.serialize. Decode one with node:v8 deserialize. "bindings" has each declaration's source, "roots" and "nodes" have the values, "pins" names what was kept on purpose. committed.bin in the project folder is the shared state. Folders under sessions belong to single chats.
- named-notebooks holds revisions with a cells.json that lists the source of each cell.
- psychoscript-notebook holds binary snapshots. Take the source from the exec calls in this project's Pi sessions.

What to do:
1. Read only. Don't run old cells and don't change or delete the old files.
2. Pick the helpers worth reusing and the values they need. Leave out one-off results.
3. Write the helpers to ${NOTEBOOK_FILE} as top-level functions, each with a one-line comment above it. Keep what is already there. Imports, npm packages, Node, fetch and timers don't work there. Use tools.exec_command, tools.apply_patch or another tool, or keep that helper as a script file in the project and call it.
4. Put small JSON values in the file as const, or keep them with store(), which writes ${NOTEBOOK_DATA_FILE}. Leave out secrets and tell me which ones.
5. Try each helper with harmless input in a cell.
6. Tell me what moved, what you left out and why.`;
}
