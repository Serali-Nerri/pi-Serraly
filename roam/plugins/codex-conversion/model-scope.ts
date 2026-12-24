import {
	toolkitInScope,
	type ModelScopeMode,
	type ScopedModelDescriptor,
} from "./shared/model-scope.ts";
export {
	MODEL_SCOPE_MODES,
	type ModelScopeMode,
} from "./shared/model-scope.ts";
export { isAutoReasoningSupported } from "./shared/auto-reasoning.ts";

/** Validates and normalizes a `"provider/modelId"` override key. */
export function normalizeModelOverrideKey(raw: string): string | undefined {
	const trimmed = raw.trim();
	const slash = trimmed.indexOf("/");
	if (slash <= 0 || slash === trimmed.length - 1) return undefined;
	if (/\s/.test(trimmed)) return undefined;
	return trimmed;
}

/** Returns whether PCC tools and guidelines are active for `model`. */
export function isModelInScope(
	model: ScopedModelDescriptor | undefined,
	scope: ModelScopeMode,
	overrides: Readonly<Record<string, boolean>>,
): boolean {
	if (!model) return false;
	// Match both the provider ThingId and resolved providerType so human-readable overrides work in Pi Roam.
	if (model.providerType && model.providerType !== model.provider) {
		const typedKey = `${model.providerType}/${model.id}`;
		if (Object.hasOwn(overrides, typedKey))
			return toolkitInScope(model, scope, overrides[typedKey]);
	}
	const key = `${model.provider}/${model.id}`;
	return toolkitInScope(
		model,
		scope,
		Object.hasOwn(overrides, key) ? overrides[key] : undefined,
	);
}
