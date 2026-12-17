import {
	defineOwnedSection,
	upsertOpaqueSection,
} from "../../prompt/owned-sections.ts";
import type { CodeModeToolDefinition, CustomToolDefinition } from "./types.js";
import type { CodeModeExecutionKind } from "../execution/runtime.js";
import {
	codeModeGlobalName,
	translateCodeModeGuideline,
	translateCodeModeToolReferences,
	translateCodeModeUsage,
} from "./tool-identity.ts";

const BUNDLED_TOOLS_HEADING =
	"Tools available in exec (signatures below are complete—call directly without checking ALL_TOOLS):";
const COMPACT_BUNDLED_TOOLS_HEADING =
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
	toolNames: readonly string[];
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

function isConfiguredCustomTool(
	tool: CodeModeToolDefinition,
): tool is CustomToolDefinition {
	return "command" in tool;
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
		isConfiguredCustomTool(tool)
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
	executionKind: CodeModeExecutionKind = "code",
	heavySystemPromptOverwrite = false,
): string {
	const bundled = tools.filter(
		(tool) => !isConfiguredCustomTool(tool) && !tool.deferLoading,
	);
	const custom = tools.filter(isConfiguredCustomTool);
	const promotedCustom = custom.filter((tool) => !tool.deferLoading);
	const emptyCalls = bundled.filter(hasEmptyCallDiscovery);
	const prose = (plain: string, compact: string) =>
		heavySystemPromptOverwrite ? compact : plain;
	const sections = [
		executionKind === "vm"
			? prose(
					"exec uses one JavaScript context for the conversation. Top-level declarations persist across cells and retain their values. Node, imports, fetch, and timers are unavailable. A stall, cancellation, memory limit, or termination clears bindings.",
					"exec=one JS context per conversation; top-level declarations and values persist across cells; no Node/imports/fetch/timers; stall/cancel/memory limit/termination clears bindings",
				)
			: executionKind === "ts"
				? prose(
						"exec runs TypeScript with persistent bindings, values, and modules across cells. Imports, npm, Node, and Web APIs are available.",
						"exec=persistent TS; bindings/values/modules persist across cells; imports/npm/Node/Web APIs available",
					)
				: executionKind === "psychoscript"
					? prose(
							"exec uses one confined Psychoscript JavaScript session for the conversation. Top-level declarations persist across cells and may be redeclared. Large idle bindings spill to disk automatically. Node, imports, fetch, and timers are unavailable.",
							"exec=one confined Psychoscript JS session; top-level bindings persist and may redeclare; large idle bindings spill to disk; no Node/imports/fetch/timers",
						)
					: executionKind === "psychoscript-notebook"
						? prose(
								"exec runs confined erasable TypeScript in a persistent Psychoscript session with durable checkpoints and automatic cold-binding disk offloading. Type annotations, interfaces, and generics are erased; enum, decorators, imports, Node, and fetch are unavailable. Top-level declarations may be redeclared.",
								"exec=confined erasable TS in persistent Psychoscript session; durable checkpoints + auto disk offload; top-level bindings may redeclare; no enum/decorators/imports/Node/fetch",
							)
						: prose(
								"Each exec call runs in a fresh JavaScript context without console, imports, Node, or browser APIs.",
								"exec=fresh restricted JS; no console/imports/Node/browser APIs",
							),
		executionKind === "vm" || executionKind === "ts"
			? prose(
					"Top-level const/let/class bindings cannot be redeclared; wrap one-off cells in a block and declare top-level bindings only for cross-cell reuse with specific, task-descriptive names.",
					"Top-level const/let/class cannot redeclare; wrap one-off cells in a block; top-level→cross-cell reuse only with specific, task-descriptive names",
				)
			: undefined,
		executionKind === "ts"
			? prose(
					"The entire cell, including tool arguments, is checked strictly. A type error prevents execution.",
					"Strict check: entire cell, including tool args. Type error→no execution",
				)
			: undefined,
		"Do not add decorative backticks to text in tool calls.",
		buildUsageSection(
			prose(BUNDLED_TOOLS_HEADING, COMPACT_BUNDLED_TOOLS_HEADING),
			bundled.filter((tool) => !hasEmptyCallDiscovery(tool)),
			[
				"exec_command",
				"write_stdin",
				"apply_patch",
				"view_image",
				"read_audio",
				"view_media",
				"change_reasoning",
				"get_context_remaining",
			],
		),
		buildUsageSection(
			heavySystemPromptOverwrite
				? "Empty-call discovery below. MUST NOT guess arg names or shapes (especially after compaction). Unknown args→call with {} first; known args→call directly"
				: "Empty-call discovery below. MUST NOT guess argument names or shapes (especially after compaction). If you are not certain of the exact current arguments, call with {} separately first. If you know them, call the operation directly.",
			emptyCalls,
		),
		buildUsageSection(CUSTOM_TOOLS_HEADING, promotedCustom),
		// The catalogue is always available, even when its first or last tool is unlisted.
		prose(
			"For deferred or unlisted tools only: list names with text(ALL_TOOLS.map(t=>t.name)) or inspect a contract with text(ALL_TOOLS.find(t=>t.name==='NAME')).",
			"Deferred/unlisted tools only: names→text(ALL_TOOLS.map(t=>t.name)); contract→text(ALL_TOOLS.find(t=>t.name==='NAME'))",
		),
		custom.length > 0
			? prose(`${CUSTOM_TOOLS_GUIDANCE}.`, CUSTOM_TOOLS_GUIDANCE)
			: undefined,
	].filter(Boolean);
	return sections.join("\n");
}

export function prepareCodeModeToolsPrompt(
	options: CodeModeSystemPromptOptions,
	tools: CodeModeToolDefinition[],
	documentationPath?: string,
	isEnabled: () => boolean = () => true,
	executionKind: CodeModeExecutionKind = "code",
	heavySystemPromptOverwrite = false,
): string {
	const sections = (options.sections ??= {});
	// Share this turn's canonical snapshot, not the changing live catalogue.
	promptCaptures.set(options, {
		toolNames: tools.map((tool) => tool.name),
		customizationGuidance: () =>
			documentationPath && isEnabled()
				? heavySystemPromptOverwrite
					? `exec custom tools→read ${documentationPath}, not Pi docs`
					: `For exec custom tools, read ${documentationPath} instead of the Pi documentation.`
				: "",
	});
	const section = buildCodeModeToolsPrompt(
		tools,
		executionKind,
		heavySystemPromptOverwrite,
	);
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
