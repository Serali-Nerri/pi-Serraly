import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
export const AUTO_REASONING_TARGET_LEVELS = [
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;

export type AutoReasoningTargetLevel =
	(typeof AUTO_REASONING_TARGET_LEVELS)[number];

const THINKING_LEVEL_ORDER: readonly ModelThinkingLevel[] = [
	"off",
	"minimal",
	...AUTO_REASONING_TARGET_LEVELS,
];

export const REASONING_UNAVAILABLE =
	"Reasoning adjustment is unavailable in this session. Continue with the current reasoning level. Other tools remain available";

/**
 * Whether a new reasoning level keeps `model`'s prompt cache. OpenAI's own API
 * marks its models for this, but refuses the update from a ChatGPT sign-in, and
 * Pi then changes the request itself, which drops the cache.
 */
export function isAutoReasoningSupported(
	model: {
		readonly api: string;
		readonly reasoning: boolean;
		readonly compat?: object;
	},
	chatGptSignIn: boolean,
): boolean {
	if (chatGptSignIn && model.api === "openai-responses") return false;
	if (
		!model.reasoning ||
		typeof model.compat !== "object" ||
		model.compat === null
	)
		return false;
	return (
		"supportsMidConvoEffort" in model.compat &&
		model.compat.supportsMidConvoEffort === true
	);
}

export function adjustReasoning(
	previous: ModelThinkingLevel,
	target: AutoReasoningTargetLevel,
	active:
		| { baseline: ModelThinkingLevel; applied: ModelThinkingLevel }
		| undefined,
	clamp?: (level: ModelThinkingLevel) => ModelThinkingLevel,
) {
	// A manual selector change supersedes our last applied level.
	const floor = previous === active?.applied ? active.baseline : previous;
	const higher =
		THINKING_LEVEL_ORDER.indexOf(target) > THINKING_LEVEL_ORDER.indexOf(floor);
	const requested = higher ? (clamp?.(target) ?? target) : floor;
	const level =
		THINKING_LEVEL_ORDER.indexOf(requested) <
		THINKING_LEVEL_ORDER.indexOf(floor)
			? floor
			: requested;
	return { floor, level };
}
