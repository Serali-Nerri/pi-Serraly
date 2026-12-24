import { rm } from "node:fs/promises";
import { join } from "node:path";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { psychoscriptIssue } from "../adapter/activation/execution-mode.ts";
import type { AdapterState } from "../adapter/activation/state.ts";
import { NOTEBOOK_FILE, notebookItems } from "../shared/notebook-file.ts";
import { notebookProblem, readNotebook } from "../shared/notebook-session.ts";
import { editInTerminal } from "../ui/external-editor.ts";
import { conversionPrompt } from "./conversion.ts";
import { notebookFiles } from "./files.ts";

const STARTER = `// Scripts and values you and the agent share. Every cell can use them by name.
// Write top-level functions and consts, with a comment above each. No imports or secrets.
//
// // Lists the TODOs in the source folder
// async function findTodos(folder = "src") {
// 	const { output } = await tools.exec_command({ cmd: "rg -n TODO " + folder });
// 	return output.split("\\n").filter(Boolean);
// }
`;

export function registerNotebookCommand(pi: ExtensionAPI, state: AdapterState) {
	pi.registerCommand("notebook", {
		description: `Edit the scripts you share with the agent in ${NOTEBOOK_FILE}`,
		getArgumentCompletions: (prefix) =>
			"convert".startsWith(prefix.trim().toLowerCase())
				? [
						{
							label: "convert",
							value: "convert",
							description: "Move an older notebook here",
						},
					]
				: [],
		handler: async (args, ctx) => {
			const action = args.trim();
			const convert = /^convert(?:\s+(.+))?$/i.exec(action);
			if (action && !convert) {
				ctx.ui.notify("Usage: /notebook [convert [old profile]]", "warning");
				return;
			}
			const blocked = whyUnavailable(ctx, state);
			if (blocked) ctx.ui.notify(blocked, "warning");
			if (convert) {
				if (!blocked)
					ctx.ui.setEditorText(await conversionPrompt(ctx.cwd, convert[1]));
				return;
			}
			await editNotebook(ctx);
		},
	});
}

/** People can edit the file whatever the settings say. The agent only reads it when nothing here applies. */
function whyUnavailable(ctx: ExtensionCommandContext, state: AdapterState) {
	const issue = psychoscriptIssue();
	if (issue) return "The agent can’t use the notebook. " + issue;
	if (!state.config.notebook.enabled)
		return "PCC Notebook is off, so the agent won’t see this file. Turn it on in /pcc.";
	if (!ctx.isProjectTrusted())
		return "The agent can’t use the notebook until you trust this project.";
	return undefined;
}

async function editNotebook(ctx: ExtensionCommandContext): Promise<void> {
	if (!ctx.hasUI) {
		ctx.ui.notify("Edit " + join(ctx.cwd, NOTEBOOK_FILE), "info");
		return;
	}
	const files = notebookFiles(ctx.cwd);
	const path = join(ctx.cwd, NOTEBOOK_FILE);
	if ((await files.read(NOTEBOOK_FILE)) === undefined)
		await files.write(NOTEBOOK_FILE, STARTER);
	const result = await ctx.ui.custom<
		Awaited<ReturnType<typeof editInTerminal>>
	>((tui, _theme, _keys, done) => {
		void editInTerminal(path, tui).then(done, (error: unknown) =>
			done({
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			}),
		);
		return { render: () => [], invalidate() {} };
	});
	if (!result.ok) ctx.ui.notify(result.error, "warning");
	if ((await files.read(NOTEBOOK_FILE)) === STARTER) {
		await rm(path);
		return;
	}
	await report(ctx);
}

async function report(ctx: ExtensionCommandContext): Promise<void> {
	try {
		const text = await readNotebook(notebookFiles(ctx.cwd));
		const problem = psychoscriptIssue()
			? null
			: await notebookProblem((await import("psychoscript")).Runtime, text);
		const count = notebookItems(text).length;
		if (problem)
			ctx.ui.notify(NOTEBOOK_FILE + " doesn’t load: " + problem, "error");
		else
			ctx.ui.notify(
				`${NOTEBOOK_FILE} has ${count} ${count === 1 ? "item" : "items"}.`,
				"info",
			);
	} catch (error) {
		ctx.ui.notify(
			error instanceof Error ? error.message : String(error),
			"error",
		);
	}
}
