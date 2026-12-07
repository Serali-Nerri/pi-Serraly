import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type {
	ExtensionContext,
	UsageRecord,
} from "@earendil-works/pi-coding-agent";
import type { RecapConfig } from "./config.ts";
import { parseRecap, RECAP_PROMPT, type Recap } from "./prompt.ts";

export function createGenerator(
	config: Readonly<RecapConfig>,
	getContext: () => ExtensionContext,
	getSessionLifetime: () => number,
	recordUsage: (record: UsageRecord) => void,
): (history: string, signal: AbortSignal) => Promise<Recap> {
	let warned = false;
	return async (history, signal) => {
		const ctx = getContext();
		const manager = ctx.sessionManager;
		const sessionId = manager.getSessionId();
		const lifetime = getSessionLifetime();
		let model = ctx.model;
		if (config.recapModel) {
			const slash = config.recapModel.indexOf("/");
			const override = ctx.modelRegistry.find(
				config.recapModel.slice(0, slash),
				config.recapModel.slice(slash + 1),
			);
			if (override && ctx.modelRegistry.hasConfiguredAuth(override))
				model = override;
			else if (!warned) {
				warned = true;
				ctx.ui.notify(
					"The recap model is unavailable. Using the current session model; check recapModel in session-recap.json.",
					"warning",
				);
			}
		}
		if (!model) throw new Error("No current model is available.");
		const reasoning = getSupportedThinkingLevels(model)[0];
		const response = await ctx.modelRegistry
			.streamSimple(
				model,
				{
					systemPrompt: RECAP_PROMPT,
					messages: [{ role: "user", content: history, timestamp: Date.now() }],
				},
				{
					signal,
					sessionId: `${sessionId}:recap`,
					maxRetries: 0,
					...(reasoning && reasoning !== "off" ? { reasoning } : {}),
				},
			)
			.result();
		// Cancellation, provider errors and invalid recap output can all still incur usage.
		const { usage } = response;
		if (
			getSessionLifetime() === lifetime &&
			getContext().sessionManager === manager &&
			manager.getSessionId() === sessionId &&
			(usage.totalTokens ||
				usage.input ||
				usage.output ||
				usage.cacheRead ||
				usage.cacheWrite ||
				usage.cost.total)
		) {
			try {
				recordUsage({
					kind: "session-recap",
					provider: response.provider,
					model: response.responseModel ?? response.model,
					usage,
					note: `api: ${response.api}`,
				});
			} catch {
				/* Accounting must not interrupt recap generation. */
			}
		}
		if (response.stopReason !== "stop" && response.stopReason !== "length")
			throw new Error("The recap request did not complete.");
		return parseRecap(
			response.content
				.filter((part) => part.type === "text")
				.map((part) => part.text)
				.join(""),
		);
	};
}
