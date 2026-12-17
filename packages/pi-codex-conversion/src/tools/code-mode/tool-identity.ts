import type { CodeModeToolDefinition, CodeModeToolIdentity } from "./types.ts";

const DEFAULT_TOOL_NAMESPACE = "functions";
const VALID_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const globalNameCache = new Map<string, string>();

export function codeModeGlobalName(toolKey: string): string {
	if (!toolKey) return "_";
	const cached = globalNameCache.get(toolKey);
	if (cached !== undefined) return cached;
	let identifier: string;
	if (VALID_IDENT_RE.test(toolKey)) {
		identifier = toolKey;
	} else {
		const first = toolKey.charCodeAt(0);
		const firstValid =
			(first >= 65 && first <= 90) ||
			(first >= 97 && first <= 122) ||
			first === 95 ||
			first === 36;
		identifier =
			(firstValid ? toolKey[0]! : "_") +
			toolKey.slice(1).replace(/[^A-Za-z0-9_$]/g, "_");
	}
	if (globalNameCache.size >= 4096) globalNameCache.clear();
	globalNameCache.set(toolKey, identifier);
	return identifier;
}

export function translateCodeModeUsage(
	usage: string,
	toolName: string,
): string {
	return translateCodeModeToolReferences(usage, toolName);
}

export function translateCodeModeToolReferences(
	text: string,
	toolName: string,
): string {
	const globalName = codeModeGlobalName(toolName);
	if (globalName === toolName) return text;
	const replacement = () => `tools.${globalName}`;
	const escapedName = escapeRegExp(toolName);
	let translated = text.replace(
		new RegExp(`\\btools\\s*\\.\\s*${escapedName}(?![A-Za-z0-9_$-])`, "g"),
		replacement,
	);
	for (const literal of [
		JSON.stringify(toolName),
		`'${toolName.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`,
	]) {
		translated = translated.replace(
			new RegExp(`\\btools\\s*\\[\\s*${escapeRegExp(literal)}\\s*\\]`, "g"),
			replacement,
		);
	}
	return translated;
}

export function translateCodeModeGuideline(
	guideline: string,
	toolName: string,
): string {
	const globalName = codeModeGlobalName(toolName);
	const translated = translateCodeModeToolReferences(guideline, toolName);
	return globalName !== toolName && translated.startsWith(`${toolName}:`)
		? `${globalName}${translated.slice(toolName.length)}`
		: translated;
}

export function resolveCodeModeToolIdentity(
	tool: CodeModeToolDefinition,
): CodeModeToolIdentity {
	return tool.toolName ?? { name: tool.name };
}

export function codeModeNameForToolIdentity(
	identity: CodeModeToolIdentity,
): string {
	const namespace = identity.namespace;
	if (!namespace || namespace === DEFAULT_TOOL_NAMESPACE) return identity.name;
	return namespace.endsWith("_") || identity.name.startsWith("_")
		? `${namespace}${identity.name}`
		: `${namespace}__${identity.name}`;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
