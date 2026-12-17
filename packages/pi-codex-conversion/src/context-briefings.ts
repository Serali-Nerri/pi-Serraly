import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { recordCodexContextBriefings as wireRecordCodexContextBriefings } from "@howaboua/pi-codex-wire/developer-context";

export {
	CODEX_CONTEXT_BRIEFING_TYPE,
	type CodexContextBriefing,
	type CodexContextBriefingHandler,
	hasCodexContextBriefingHost,
	registerCodexContextBriefing,
	registerCodexContextBriefingHost,
} from "@howaboua/pi-codex-wire/developer-context";

export async function recordCodexContextBriefings(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	windowId: string | undefined,
	messages?: readonly AgentMessage[],
): Promise<void> {
	try {
		await wireRecordCodexContextBriefings(pi, ctx, windowId, messages);
	} catch (error) {
		if (!ctx.signal?.aborted) throw error;
	}
}
