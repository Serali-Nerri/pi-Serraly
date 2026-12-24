import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	contextBriefingWindow,
	recordContextBriefing,
	registerContextBriefing,
} from "./board/context-briefing.js";
import type { RecommendedChange } from "./shared/recommended/confirm.js";
import { communicationGuidance } from "./shared/routing.js";
import type { FeatureSettings } from "./settings-navigation.js";

export interface CommsFeature extends FeatureSettings {
	enabled(ctx: ExtensionContext): boolean;
	recommended?: {
		changes(ctx: ExtensionContext): RecommendedChange[];
		apply(ctx: ExtensionContext): Promise<void>;
	};
}

export function registerCommunicationGuidance(
	pi: ExtensionAPI,
	notes?: CommsFeature,
	board?: CommsFeature,
): void {
	const owner =
		notes && board
			? "agent-comms-routing"
			: notes
				? "notes-routing"
				: "board-routing";
	registerContextBriefing(pi, async (ctx, windowId, messages) => {
		// Feature owners supply enablement independently of provider declarations.
		const capabilities = [
			notes?.enabled(ctx) ?? false,
			board?.enabled(ctx) ?? false,
		] as const;
		const routing = communicationGuidance(...capabilities);
		const previous = messages
			?.flatMap((message) => {
				if (
					message.role !== "custom" ||
					message.customType !== "codex-context-briefing"
				)
					return [];
				const details = message.details;
				return details &&
					typeof details === "object" &&
					"owner" in details &&
					details.owner === owner &&
					"id" in details &&
					typeof details.id === "string"
					? [{ id: details.id, content: message.content }]
					: [];
			})
			.at(-1);
		if (!routing && !previous) return;
		const content =
			routing ||
			`${notes && board ? "Notes and Board are" : notes ? "Notes is" : "Board is"} currently inactive. Earlier communication routing no longer applies.`;
		if (previous?.content === content) return;
		await recordContextBriefing(
			pi,
			ctx,
			owner,
			JSON.stringify([
				ctx.sessionManager.getSessionId(),
				contextBriefingWindow(ctx, windowId),
				...capabilities,
				previous?.id,
			]),
			async () => content,
		);
	});
}
