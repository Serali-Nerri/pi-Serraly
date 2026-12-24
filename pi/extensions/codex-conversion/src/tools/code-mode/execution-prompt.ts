import {
	defineOwnedSection,
	upsertOpaqueSection,
} from "../../prompt/owned-sections.ts";
import { PSYCHOSCRIPT_ENVIRONMENT } from "../../shared/execution-copy.ts";
import {
	availableExecutionMode,
	type ExecutionMode,
} from "../../adapter/activation/execution-mode.ts";
import {
	isCustomToolDefinition,
	type CodeModeToolDefinition,
} from "./types.js";
import {
	codeModeGlobalName,
	translateCodeModeGuideline,
	translateCodeModeToolReferences,
	translateCodeModeUsage,
} from "./tool-identity.ts";

const BUNDLED_TOOLS_HEADING =
	"Tools available in exec (exact signatures; call directly, do not check ALL_TOOLS):";
const CUSTOM_TOOLS_HEADING = "Configured custom tools:";
const CUSTOM_TOOLS_GUIDANCE =
	"Prefer custom tools for command-backed capabilities";
export const CODE_MODE_TOOLS_SECTION = "exec_tools";

export interface CodeModeSystemPromptOptions {
	forceSystemPrompt?: string | undefined;
	sections?: Record<string, string> | undefined;
}

interface CodeModePromptCapture {
	customizationGuidance(): string;
}

const promptCaptures = new WeakMap<
	CodeModeSystemPromptOptions,
	CodeModePromptCapture
>();

export function getCodeModePromptCapture(
	options: CodeModeSystemPromptOptions,
): CodeModePromptCapture | undefined {
	return promptCaptures.get(options);
}

export function isCodeModeToolListed(tool: CodeModeToolDefinition): boolean {
	return !(
		"invoke" in tool &&
		tool.deferLoading &&
		tool.discoverWhenDeferred === false
	);
}

export function formatCodeModeToolContract(
	tool: CodeModeToolDefinition,
): string {
	return [
		`Usage: ${translateCodeModeUsage("discoveryUsage" in tool && tool.discoveryUsage ? tool.discoveryUsage : tool.usage, tool.name)}`,
		tool.description
			? translateCodeModeToolReferences(tool.description, tool.name)
			: undefined,
		tool.promptSnippet
			? translateCodeModeToolReferences(tool.promptSnippet, tool.name)
			: undefined,
		...(tool.promptGuidelines ?? []).map((guideline) =>
			translateCodeModeGuideline(guideline, tool.name),
		),
		tool.namespace?.instructions
			? `Instructions: ${tool.namespace.instructions}`
			: undefined,
		isCustomToolDefinition(tool)
			? tool.discovery === "empty"
				? undefined
				: 'Schema: {"type":"string"}'
			: !hasEmptyCallDiscovery(tool) &&
				  "inputSchema" in tool &&
				  tool.inputSchema
				? `Schema: ${formatSchema(tool.inputSchema)}`
				: undefined,
		tool.output ? `Output: ${tool.output}` : undefined,
		tool.annotations
			? `Annotations: ${JSON.stringify(tool.annotations)}`
			: undefined,
	]
		.filter(Boolean)
		.join("\n");
}

function formatSchema(schema: unknown): string {
	try {
		return JSON.stringify(schema);
	} catch {
		return "[unavailable schema]";
	}
}

function hasEmptyCallDiscovery(tool: CodeModeToolDefinition): boolean {
	return "invoke" in tool && tool.discovery === "empty";
}

function renderStandingTool(tool: CodeModeToolDefinition): string[] {
	const name = codeModeGlobalName(tool.name);
	const binding = `tools.${name}`;
	const emptyDiscovery = hasEmptyCallDiscovery(tool);
	const description = translateCodeModeToolReferences(
		tool.description ?? "",
		tool.name,
	).trim();
	const usage = translateCodeModeUsage(tool.usage, tool.name);
	const call = usage.startsWith(`${binding}(`) ? usage : undefined;
	const entry = emptyDiscovery
		? `- ${binding}()${description ? `: ${description}` : ""}`
		: call
			? `- ${call}${description ? `; ${description}` : ""}`
			: `- ${binding}: ${[description, `Usage: ${usage}`].filter(Boolean).join("; ")}`;
	if (!("invoke" in tool) || tool.translatePromptMetadata !== true)
		return [entry];
	const labels = [binding, name, tool.name, tool.topLevelName];
	return [
		entry,
		...(tool.promptGuidelines ?? []).map((guideline) => {
			const translated = translateCodeModeGuideline(guideline, tool.name);
			const label = labels.find(
				(label) => label && translated.startsWith(`${label}:`),
			);
			const rule = label
				? translated.slice(label.length + 1).trimStart()
				: translated;
			return `- ${binding}: ${rule}`;
		}),
	];
}

function buildUsageSection(
	heading: string,
	tools: CodeModeToolDefinition[],
	priority: readonly string[] = [],
): string {
	if (tools.length === 0) return "";
	return `${heading}\n${[...tools]
		.sort((left, right) => {
			const rank = (name: string) => {
				const index = priority.indexOf(name);
				return index === -1 ? priority.length : index;
			};
			return (
				rank(left.name) - rank(right.name) ||
				left.name.localeCompare(right.name)
			);
		})
		.flatMap(renderStandingTool)
		.join("\n")}`;
}

export function buildCodeModeToolsPrompt(
	tools: CodeModeToolDefinition[],
	executionKind: ExecutionMode = availableExecutionMode(),
): string {
	const bundled = tools.filter(
		(tool) => !isCustomToolDefinition(tool) && !tool.deferLoading,
	);
	const custom = tools.filter(isCustomToolDefinition);
	const promotedCustom = custom.filter((tool) => !tool.deferLoading);
	const emptyCalls = bundled.filter(hasEmptyCallDiscovery);
	const sections = [
		executionKind === "vm"
			? "exec=one JS context per conversation; top-level declarations persist; no Node/imports/fetch/timers; cancel doesn't roll back; stall/forced stop/memory limit/termination clears bindings, keeps stored JSON"
			: PSYCHOSCRIPT_ENVIRONMENT,
		executionKind === "vm"
			? "Top-level const/let/class cannot redeclare; wrap one-off cells in a block; top-level→cross-cell reuse only with specific, task-descriptive names"
			: undefined,
		"No decorative backticks in tool calls",
		buildUsageSection(
			BUNDLED_TOOLS_HEADING,
			bundled.filter((tool) => !hasEmptyCallDiscovery(tool)),
			[
				"exec_command",
				"write_stdin",
				"apply_patch",
				"view_media",
				"change_reasoning",
				"get_context_remaining",
			],
		),
		buildUsageSection(
			"Empty-call discovery below. MUST NOT guess arg names or shapes (especially after compaction). Unknown args→call with {} first; known args→call directly",
			emptyCalls,
		),
		buildUsageSection(CUSTOM_TOOLS_HEADING, promotedCustom),
		// The catalogue is always available, even when its first or last tool is unlisted.
		"Deferred/unlisted tools only: names→text(ALL_TOOLS.map(t=>t.name)); contract→text(ALL_TOOLS.find(t=>t.name==='NAME'))",
		custom.length > 0 ? CUSTOM_TOOLS_GUIDANCE : undefined,
	].filter(Boolean);
	return sections.join("\n");
}

export function prepareCodeModeToolsPrompt(
	options: CodeModeSystemPromptOptions,
	tools: CodeModeToolDefinition[],
	documentationPath?: string,
	isEnabled: () => boolean = () => true,
	executionKind: ExecutionMode = availableExecutionMode(),
): string {
	const sections = (options.sections ??= {});
	// Share this turn's canonical snapshot, not the changing live catalogue.
	promptCaptures.set(options, {
		customizationGuidance: () =>
			documentationPath && isEnabled()
				? `exec custom tools→read ${documentationPath} first`
				: "",
	});
	const section = buildCodeModeToolsPrompt(tools, executionKind);
	if (options.forceSystemPrompt !== undefined) {
		options.forceSystemPrompt = upsertOpaqueSection(
			options.forceSystemPrompt,
			CODE_MODE_TOOLS_SECTION,
			isEnabled() ? section : "",
		);
	} else {
		defineOwnedSection(sections, CODE_MODE_TOOLS_SECTION, () =>
			isEnabled() ? section : "",
		);
	}
	return section;
}
