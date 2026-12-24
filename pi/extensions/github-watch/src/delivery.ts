import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { CodexDeveloperMessageRequest } from "@thelya/pi-codex-conversion/developer-messages";
import { sanitizeDiagnostic, type WatchFailure } from "./shared/model.js";

export function deliverToSession(
	pi: Pick<ExtensionAPI, "events" | "sendUserMessage">,
	content: string,
	now: number,
): WatchFailure | undefined {
	const request: CodexDeveloperMessageRequest = {
		protocol: 1,
		content,
		message: { customType: "github-watch", content, display: true },
		options: { deliverAs: "steer", triggerTurn: true },
	};
	try {
		pi.events.emit(
			"@howaboua/pi-codex-conversion.developer-custom-message/v1",
			request,
		);
		if (request.outcome?.ok) return;
		if (request.outcome?.reason === "delivery")
			return {
				kind: "delivery",
				summary: sanitizeDiagnostic(request.outcome.error),
				at: now,
			};
		pi.sendUserMessage(content, { deliverAs: "steer" });
	} catch (error) {
		return {
			kind: "delivery",
			summary: sanitizeDiagnostic(
				error instanceof Error ? error.message : "Session delivery failed.",
			),
			at: now,
		};
	}
}
