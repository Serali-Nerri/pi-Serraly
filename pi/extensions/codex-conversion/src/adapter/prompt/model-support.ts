import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface ToolkitModelDescriptor {
	provider: string;
	api: string;
	id: string;
}

export function supportsViewImageInputs(
	model: ExtensionContext["model"],
): boolean {
	return Array.isArray(model?.input) && model.input.includes("image");
}

export function isResponsesModel(
	model: Partial<ToolkitModelDescriptor> | null | undefined,
): boolean {
	if (!model) return false;
	return (model.api ?? "").toLowerCase().includes("responses");
}
