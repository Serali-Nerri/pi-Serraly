import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createBoardFeature } from "./src/board/feature.js";
import {
	type CommsFeature,
	registerCommunicationGuidance,
} from "./src/guidance.js";
import { createNotesFeature } from "./src/notes/feature.js";
import type { OpenSettings } from "./src/settings-navigation.js";
import { claimOnlyCopy } from "./src/shared/only-copy/claim.js";

export default async function agentComms(pi: ExtensionAPI): Promise<void> {
	if (!claimOnlyCopy(pi, "@howaboua/pi-agent-comms")) return;

	let board: CommsFeature | undefined;
	const open: OpenSettings = async (ctx, initial) => {
		let tab: typeof initial | undefined = initial;
		while (tab) {
			tab = await (tab === "notes" ? notes : board)?.openSettings(ctx);
		}
	};
	const notes = createNotesFeature(pi, open, () => board?.recommended);
	board = await createBoardFeature(pi, open);
	registerCommunicationGuidance(pi, notes, board);
}
