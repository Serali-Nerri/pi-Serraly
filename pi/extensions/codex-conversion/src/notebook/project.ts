import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AdapterState } from "../adapter/activation/state.ts";
import { notebookPrompt } from "../shared/notebook-file.ts";
import { readNotebook } from "../shared/notebook-session.ts";
import { notebookFiles } from "./files.ts";

/** Cells run what the project's file declares, so only in a folder the user trusts. */
export function notebookIsOn(
	ctx: Pick<ExtensionContext, "isProjectTrusted">,
	state: Pick<AdapterState, "config" | "executionMode">,
): boolean {
	return (
		state.config.notebook.enabled &&
		state.executionMode === "psychoscript" &&
		ctx.isProjectTrusted()
	);
}

/** What the agent should know about the project's notebook now, if it is on. */
export async function notebookBriefing(
	ctx: ExtensionContext,
	state: Pick<AdapterState, "config" | "executionMode">,
): Promise<string | undefined> {
	if (!notebookIsOn(ctx, state)) return;
	try {
		return notebookPrompt(await readNotebook(notebookFiles(ctx.cwd)));
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}
