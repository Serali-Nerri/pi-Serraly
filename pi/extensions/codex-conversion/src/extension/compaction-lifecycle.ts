import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	assertOpaqueCheckpointRoute,
	findLatestCompactionEntry,
} from "../adapter/compaction/checkpoint-guard.ts";
import { prepareExtensionCompaction } from "../compaction.ts";
import type { AdapterState } from "../adapter/activation/state.ts";

export function registerToolkitCompaction(
	pi: ExtensionAPI,
	state: AdapterState,
): void {
	pi.on("session_before_compact", async (event, ctx) => {
		try {
			const prepared = await prepareExtensionCompaction(pi, event, ctx);
			if (prepared?.cancel || prepared?.compaction) return prepared;
			await assertOpaqueCheckpointRoute(
				pi,
				ctx,
				findLatestCompactionEntry(event.branchEntries),
			);
			return prepared;
		} catch (error) {
			ctx.ui.notify(
				`Compaction preparation failed: ${error instanceof Error ? error.message : String(error)}. The existing context remains.`,
				"error",
			);
			return { cancel: true };
		}
	});
	pi.on("session_compact", () => {
		// A retained binding notice may predate bindings created in the compacted window.
		state.bindingStatus = undefined;
	});
}
