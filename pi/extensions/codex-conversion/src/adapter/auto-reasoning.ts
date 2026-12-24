import {
	AUTO_REASONING_TARGET_LEVELS,
	REASONING_UNAVAILABLE,
	adjustReasoning,
} from "../shared/auto-reasoning.ts";
import { AUTO_REASONING_GUIDANCE } from "../shared/tool-copy.ts";
import { obj, type Static } from "@earendil-works/pi-schema";
import { StringEnum } from "../tools/string-enum.ts";
import type {
	ExtensionAPI,
	ExtensionContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { AdapterState } from "./activation/state.ts";
import { resolveAdapterRuntimePlanForState } from "./activation/runtime-plan.ts";
import {
	auxiliaryToolRenderers,
	displayRecord,
} from "../ui/tool-rendering/auxiliary-tool.ts";

const reasoningLane = ({
	provider,
	api,
	id,
}: NonNullable<ExtensionContext["model"]>) =>
	JSON.stringify([provider, api, id]);

type Level = ReturnType<ExtensionAPI["getThinkingLevel"]>;
const PARAMETERS = obj(
	{ level: StringEnum(AUTO_REASONING_TARGET_LEVELS) },
	{ open: true },
);
interface AutoReasoning {
	begin(ctx: ExtensionContext): void;
	settle(ctx: ExtensionContext): void;
	guidance(): string;
	tool: ToolDefinition<typeof PARAMETERS, { level: Level; floor: Level }>;
}

export function createAutoReasoning(
	pi: ExtensionAPI,
	state: AdapterState,
): AutoReasoning {
	let baseline: { level: Level; lane: string; session: string } | undefined;
	let applied: Level | undefined;
	const guidance = () => AUTO_REASONING_GUIDANCE;
	const matches = (ctx: ExtensionContext) =>
		baseline &&
		ctx.model &&
		baseline.lane === reasoningLane(ctx.model) &&
		baseline.session === ctx.sessionManager.getSessionId();
	const begin = (ctx: ExtensionContext) => {
		if (
			!resolveAdapterRuntimePlanForState(ctx, state).autoReasoning ||
			!ctx.model
		)
			return;
		if (!matches(ctx)) {
			baseline = {
				level: pi.getThinkingLevel(),
				lane: reasoningLane(ctx.model),
				session: ctx.sessionManager.getSessionId(),
			};
			applied = undefined;
		}
	};
	return {
		begin,
		guidance,
		settle(ctx: ExtensionContext) {
			const restore =
				matches(ctx) &&
				applied !== undefined &&
				pi.getThinkingLevel() === applied
					? baseline?.level
					: undefined;
			baseline = undefined;
			applied = undefined;
			if (restore !== undefined) pi.setThinkingLevel(restore);
		},
		tool: {
			name: "change_reasoning",
			defaultActive: false,
			label: "Change Reasoning",
			description: AUTO_REASONING_GUIDANCE,
			prepareLoadout: () => ({
				descriptions: { change_reasoning: guidance() },
			}),
			parameters: PARAMETERS,
			...auxiliaryToolRenderers(
				"Reasoning adjustment failed",
				(_args, result) => {
					const details = displayRecord(result?.details);
					return {
						active: "Adjusting reasoning",
						complete: "Adjusted reasoning",
						...(result
							? {
									summary: `${details["level"]} effort · user floor ${details["floor"]}`,
									body: "",
								}
							: {}),
					};
				},
			),
			async execute(
				_id: string,
				params: Static<typeof PARAMETERS>,
				_signal: AbortSignal | undefined,
				_update: unknown,
				ctx: ExtensionContext,
			) {
				if (!resolveAdapterRuntimePlanForState(ctx, state).autoReasoning)
					throw new Error(REASONING_UNAVAILABLE);
				begin(ctx);
				if (!baseline) throw new Error(REASONING_UNAVAILABLE);
				const previous = pi.getThinkingLevel();
				const { floor, level } = adjustReasoning(
					previous,
					params.level,
					applied === undefined
						? undefined
						: { baseline: baseline.level, applied },
				);
				baseline.level = floor;
				pi.setThinkingLevel(level);
				applied = pi.getThinkingLevel();
				const details = { level: applied, floor: baseline.level };
				return {
					content: [
						{
							type: "text" as const,
							text: `${JSON.stringify(details)}\nResets to ${baseline.level} when the turn ends.`,
						},
					],
					details,
				};
			},
		},
	};
}
