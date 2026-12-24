export const MODEL_SCOPE_MODES = ["all", "automatic", "selected"] as const;

export type ModelScopeMode = (typeof MODEL_SCOPE_MODES)[number];

export interface ScopedModelDescriptor {
	readonly provider: string;
	readonly providerType?: string | undefined;
	readonly api?: string | undefined;
	readonly id: string;
}

/** Matches Codex and GPT models when `modelScope` is `"automatic"`. */
function isPreferredToolkitModel(model: ScopedModelDescriptor): boolean {
	const provider = (model.providerType ?? model.provider).toLowerCase();
	const api = (model.api ?? "").toLowerCase();
	const id = model.id.toLowerCase();
	const isCopilotGpt =
		(provider.includes("copilot") || api.includes("copilot")) &&
		id.includes("gpt");
	const isOpenAiGpt = provider.includes("openai") && id.includes("gpt");
	return (
		provider.includes("codex") ||
		api.includes("codex") ||
		id.includes("codex") ||
		isOpenAiGpt ||
		isCopilotGpt
	);
}

export function toolkitInScope(
	model: ScopedModelDescriptor,
	scope: ModelScopeMode,
	override: boolean | null | undefined,
): boolean {
	return (
		override ??
		(scope === "all" ||
			(scope === "automatic" && isPreferredToolkitModel(model)))
	);
}
