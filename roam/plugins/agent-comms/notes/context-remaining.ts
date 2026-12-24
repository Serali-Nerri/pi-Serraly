import {
	agentTool,
	type Context,
	obj,
	unknown,
} from "@earendil-works/pi-roam/v1";
import type {
	Agent,
	AssistantMessage,
	Cursor,
	Models,
	ToolExecutionApi,
} from "@earendil-works/pi-roam/v1/worker";
import {
	defineTool,
	type HarnessTool,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { CommsSettingsKind } from "../contract.ts";
import { jsonResult } from "../result.ts";

export function contextUsage(
	message: AssistantMessage,
	agent: Agent,
	models: Models,
) {
	// Roam registers models under a provider Thing ID. The assistant
	// message may instead carry the transport's pi-ai provider name.
	const selected = agent.model;
	const model =
		selected?.modelId === message.model
			? selected
			: { provider: message.provider, modelId: message.model };
	const size =
		models.getModel(model.provider, model.modelId)?.contextWindow ?? 0;
	const { input, cacheRead, cacheWrite, output } = message.usage;
	const used = Math.min(size, input + cacheRead + cacheWrite + output);
	if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(used)) return;
	return { size, used };
}

export const CONTEXT_REMAINING_TOOL = agentTool(
	CommsSettingsKind.name,
	"get_context_remaining",
);

async function latestUsage(api: ToolExecutionApi, context: Context) {
	const agent = await api.agent(context);
	return api.commit(async (tx) => {
		const after = (await tx.latestHeadMarker(api.conversationId))?.id ?? 0;
		let cursor: Cursor | undefined;
		do {
			const page = await tx.scanEntries(
				{ conversationId: api.conversationId, order: "descending" },
				64,
				cursor,
			);
			for (const entry of page.items) {
				if (entry.id <= after) return;
				const message = entry.model?.[0];
				if (
					message?.role === "assistant" &&
					message.stopReason !== "error" &&
					message.stopReason !== "aborted"
				)
					return contextUsage(message, agent, api.models);
			}
			cursor = page.next;
		} while (cursor !== undefined);
	}, context);
}

export function createContextRemainingTool(): HarnessTool {
	return defineTool({
		name: CONTEXT_REMAINING_TOOL,
		description: "Window size, tokens and percentage left",
		parameters: obj({}),
		structuredOutputSchema: unknown(),
		replay: "safe",
		execute: async (_args, api, context) => {
			const usage = await latestUsage(api, context);
			const remaining = usage && usage.size - usage.used;
			return jsonResult({
				contextWindow: usage?.size ?? null,
				remainingTokens: remaining ?? null,
				remainingPercent:
					usage && remaining !== undefined
						? Math.round((remaining / usage.size) * 1000) / 10
						: null,
			});
		},
	});
}
