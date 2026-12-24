// Native Durable auto-reasoning controller for howaboua.pcc.
// Adjusts `AgentDoc.thinkingLevel` mid-run for models with `compat.supportsMidConvoEffort`
// (pi-ai emits cache-preserving mid-conversation effort updates), never lowers below the
// user's starting level, respects manual selector changes mid-run, and restores the baseline
// in `GenerationTask.onRunEnd` across restarts/reloads via `AutoReasoningDoc`.

import type { Context } from "@earendil-works/pi-roam/v1";
import {
	AgentDoc,
	type ConversationId,
	clampThinkingLevel,
	configure,
	defineDoc,
	type Models,
	type ModelThinkingLevel,
	type ToolExecutionApi,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	isAutoReasoningSupported,
	isModelInScope,
	type ModelScopeMode,
} from "./model-scope.ts";

import {
	adjustReasoning,
	REASONING_UNAVAILABLE,
	type AutoReasoningTargetLevel,
} from "./shared/auto-reasoning.ts";
export { AUTO_REASONING_TARGET_LEVELS } from "./shared/auto-reasoning.ts";
type ActiveAutoReasoning = {
	provider: string;
	api: string;
	modelId: string;
	baseline: ModelThinkingLevel;
	applied: ModelThinkingLevel;
};

type AutoReasoningDocState = {
	active?: ActiveAutoReasoning;
};

/** Latest-only per-conversation record of an active temporary reasoning override (`fork: "initial"`). */
const AutoReasoningDoc = defineDoc<AutoReasoningDocState>({
	kind: "howaboua.pcc.auto-reasoning",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({}),
	checkpointWhen: () => true,
});

export interface AutoReasoningConfig {
	readonly autoReasoning: boolean;
	readonly modelScope: ModelScopeMode;
	readonly modelOverrides: Readonly<Record<string, boolean>>;
}

export interface AutoReasoningController {
	adjust(
		target: AutoReasoningTargetLevel,
		api: ToolExecutionApi,
		context: Context,
	): Promise<{ level: ModelThinkingLevel; floor: ModelThinkingLevel }>;
	settle(
		conversationId: ConversationId,
		models: Models,
		context: Context,
	): Promise<void>;
}

function sameModelLane(
	active: ActiveAutoReasoning,
	provider: string,
	api: string,
	modelId: string,
): boolean {
	return (
		active.provider === provider &&
		active.api === api &&
		active.modelId === modelId
	);
}

/** Creates the auto-reasoning state controller shared by `change_reasoning` and `onRunEnd`. */
export function createAutoReasoningController(options: {
	getConfig: () => AutoReasoningConfig;
	getHarness: () => OpenHarness | undefined;
	getProviderType: (providerId: string) => string | undefined;
	isChatGptSignIn: (providerId: string) => boolean;
}): AutoReasoningController {
	const activeByConv = new Set<ConversationId>();
	const checkedByConv = new Set<ConversationId>();

	return {
		async adjust(target, api, context) {
			const config = options.getConfig();
			if (!config.autoReasoning) throw new Error(REASONING_UNAVAILABLE);

			const agent = await api.agent(context);
			const modelRef = agent.model;
			const model = modelRef
				? api.models.getModel(modelRef.provider, modelRef.modelId)
				: undefined;
			if (!model) throw new Error(REASONING_UNAVAILABLE);
			if (
				!isModelInScope(
					{
						provider: model.provider,
						providerType: options.getProviderType(model.provider),
						api: model.api,
						id: model.id,
					},
					config.modelScope,
					config.modelOverrides,
				)
			) {
				throw new Error(REASONING_UNAVAILABLE);
			}
			if (
				!isAutoReasoningSupported(
					model,
					options.isChatGptSignIn(model.provider),
				)
			) {
				throw new Error(
					`Reasoning adjustment is not supported for ${model.provider}/${model.id}. Continue with the current reasoning level. Other tools remain available`,
				);
			}

			const result = await api.commit(async (tx) => {
				const agentDoc = await tx.doc(AgentDoc, api.conversationId);
				const stateDoc = await tx.doc(AutoReasoningDoc, api.conversationId);
				const previous: ModelThinkingLevel = agentDoc.thinkingLevel ?? "off";
				const existing = stateDoc.active;

				const { floor: baseline, level: effective } = adjustReasoning(
					previous,
					target,
					existing &&
						sameModelLane(existing, model.provider, model.api, model.id)
						? existing
						: undefined,
					(level) => clampThinkingLevel(model, level),
				);
				if (effective !== previous) {
					await configure(tx, api.conversationId, { thinkingLevel: effective });
				}

				const active = effective !== baseline;
				if (active) {
					stateDoc.active = {
						provider: model.provider,
						api: model.api,
						modelId: model.id,
						baseline,
						applied: effective,
					};
				} else {
					delete stateDoc.active;
				}

				return { level: effective, floor: baseline, active };
			}, context);

			checkedByConv.add(api.conversationId);
			if (result.active) activeByConv.add(api.conversationId);
			else activeByConv.delete(api.conversationId);

			return { level: result.level, floor: result.floor };
		},

		async settle(conversationId, models, context) {
			if (
				!activeByConv.has(conversationId) &&
				checkedByConv.has(conversationId)
			)
				return;
			const open = options.getHarness();
			if (!open || open.closing) return;
			const conv = await open.durable.conversation(conversationId, context);
			if (!conv) return;

			await conv.commit(async (tx) => {
				const stateDoc = await tx.doc(AutoReasoningDoc, conversationId);
				const active = stateDoc.active;
				if (!active) return;
				delete stateDoc.active;

				const agentDoc = await tx.doc(AgentDoc, conversationId);
				const current: ModelThinkingLevel = agentDoc.thinkingLevel ?? "off";
				if (current !== active.applied) return;
				if (
					agentDoc.model?.provider !== active.provider ||
					agentDoc.model?.modelId !== active.modelId
				)
					return;
				const currentModel = models.getModel(active.provider, active.modelId);
				if (currentModel && currentModel.api !== active.api) return;

				await configure(tx, conversationId, { thinkingLevel: active.baseline });
			}, context);

			activeByConv.delete(conversationId);
			checkedByConv.add(conversationId);
		},
	};
}
