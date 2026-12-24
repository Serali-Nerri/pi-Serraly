import { isRecord } from "./config-document.ts";
import {
	normalizeProviderList,
	normalizeToolDetailsMode,
	resolveLegacyToolDetails,
} from "./config-normalizers.ts";
import {
	legacyAllProvidersMode,
	migrateFlatModelScopeOverrides,
	normalizeModelScopeOverrides,
	normalizeModelScopeMode,
} from "./model-scope.ts";

export const TOOLKIT_SCOPE_KEY = "toolkitScope";
export const TOOLKIT_STATUS_LINE_KEY = "toolkitStatusLine";

export function readLegacyToolkitScope(
	document: Record<string, unknown>,
): Record<string, unknown> {
	const scope = isRecord(document["scope"]) ? document["scope"] : {};
	const mode =
		normalizeModelScopeMode(scope["mode"]) ??
		legacyAllProvidersMode(scope["allProviders"]) ??
		(typeof document["useOnAllModels"] === "boolean"
			? document["useOnAllModels"]
				? "all"
				: "automatic"
			: undefined);
	const rules = scope["modelOverrides"];
	const providers =
		scope["additionalProviders"] ??
		(typeof document["useAdapterProviders"] === "boolean"
			? document["useAdapterProviders"]
				? (document["adapterProviders"] ?? [])
				: []
			: undefined);
	return {
		...(mode !== undefined ? { mode } : {}),
		...(rules !== undefined
			? {
					modelOverrides: Array.isArray(rules)
						? migrateFlatModelScopeOverrides(rules)
						: normalizeModelScopeOverrides(rules),
				}
			: {}),
		...(Array.isArray(providers)
			? { additionalProviders: normalizeProviderList(providers) }
			: {}),
	};
}

export function readToolkitScope(
	document: Record<string, unknown>,
): Record<string, unknown> {
	const current = document[TOOLKIT_SCOPE_KEY];
	if (current === null) return {};
	return isRecord(current) ? current : readLegacyToolkitScope(document);
}

export const LEGACY_UI_KEYS = [
	"backgroundShellWidget",
	"backgroundShellToggleShortcut",
	"backgroundShellPrevShortcut",
	"backgroundShellNextShortcut",
	"backgroundShellCloseShortcut",
] as const;

export const TOOLKIT_DISPLAY_KEYS = [
	...LEGACY_UI_KEYS,
	"toolDetails",
	"toolRenaming",
	"toolRendering",
	"compactTools",
	"codeModeDetails",
] as const;

export function readLegacyStatusLine(
	document: Record<string, unknown>,
): boolean | undefined {
	const ui = document["ui"];
	const statusLine = isRecord(ui) ? ui["statusLine"] : undefined;
	if (typeof statusLine === "boolean") return statusLine;
	const flatStatusLine = document["statusLine"];
	return typeof flatStatusLine === "boolean" ? flatStatusLine : undefined;
}

/** Translate only toolkit settings; leave provider and shared legacy values verbatim on disk. */
export function migrateToolkitSettings(
	document: Record<string, unknown>,
	inherited?: Record<string, unknown>,
): Record<string, unknown> {
	const ui = isRecord(document["ui"]) ? document["ui"] : {};
	const display = { ...ui };
	for (const key of LEGACY_UI_KEYS)
		if (!(key in display) && key in document) display[key] = document[key];
	if (
		!normalizeToolDetailsMode(display["toolDetails"]) &&
		("compactTools" in ui || "codeModeDetails" in ui)
	)
		display["toolDetails"] = migrateToolDetails(ui, inherited?.["ui"]);
	// One way to run cells and one prompt style are left.
	const { executionMode: _mode, notebook, prompt, ...retained } = document;
	return {
		...retained,
		...(Object.keys(display).length ? { ui: display } : {}),
		...without("notebook", notebook, [
			"journals",
			"checkpointCleanup",
			"profile",
		]),
		...without("prompt", prompt, ["heavySystemPromptOverwrite"]),
	};
}

/** The section without settings that no longer exist, or nothing if only those were in it. */
function without(name: string, section: unknown, gone: readonly string[]) {
	if (section === undefined) return {};
	if (!isRecord(section)) return { [name]: section };
	const kept = Object.fromEntries(
		Object.entries(section).filter(([key]) => !gone.includes(key)),
	);
	return Object.keys(kept).length ? { [name]: kept } : {};
}

export function projectToolkitSettings(
	document: Record<string, unknown>,
): Record<string, unknown> {
	const ui = isRecord(document["ui"]) ? document["ui"] : {};
	const current = ui[TOOLKIT_STATUS_LINE_KEY];
	const statusLine =
		typeof current === "boolean"
			? current
			: current === null
				? undefined
				: readLegacyStatusLine(document);
	const { statusLine: _legacyStatus, ...display } = ui;
	return {
		...document,
		scope: readToolkitScope(document),
		ui: { ...display, ...(statusLine !== undefined ? { statusLine } : {}) },
	};
}

function migrateToolDetails(ui: Record<string, unknown>, inherited: unknown) {
	const parent = isRecord(inherited) ? inherited : {};
	const inheritedMode = normalizeToolDetailsMode(parent["toolDetails"]);
	const inheritedCompact = parent["compactTools"];
	const inheritedDetails = parent["codeModeDetails"];
	const useLegacy =
		!inheritedMode ||
		((inheritedCompact !== undefined || inheritedDetails !== undefined) &&
			resolveLegacyToolDetails(inheritedCompact, inheritedDetails) ===
				inheritedMode);
	return resolveLegacyToolDetails(
		ui["compactTools"] ??
			(useLegacy
				? inheritedCompact
				: inheritedMode === "minimal"
					? "minimal"
					: "off"),
		ui["codeModeDetails"] ??
			(useLegacy ? inheritedDetails : inheritedMode === "preview"),
	);
}
