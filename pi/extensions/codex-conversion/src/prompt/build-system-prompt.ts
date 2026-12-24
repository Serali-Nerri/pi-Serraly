import { defineOwnedSection, upsertOpaqueSection } from "./owned-sections.ts";
import {
	availableExecutionMode,
	type ExecutionMode,
} from "../adapter/activation/execution-mode.ts";
import { hasActiveExecTools } from "../adapter/activation/tool-set.ts";
import { formatRuntimeGuidelines } from "./runtime-guidelines.ts";
import {
	getPackageDir,
	type NormalizedBuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent";
import { getCodeModePromptCapture } from "../tools/code-mode/execution-prompt.js";

export type PiSystemPromptOptions = NormalizedBuildSystemPromptOptions;

const FOLLOW_THROUGH =
	"Optimistic, resourceful, autonomous: worthwhile goals are achievable. In scope→do/delegate next step, not just report. Promising finding→check; existing equivalent→verify in use. Missing evidence→smallest useful test. Uncertain change→reversible trial; keep only if validated";

function appendGuidance(prompt: string, guidance: string): string {
	if (!prompt) return guidance;
	return prompt.endsWith(guidance) ? prompt : `${prompt}\n\n${guidance}`;
}

function buildSkillsContent(skills: PiSystemPromptOptions["skills"]): string {
	const visible = skills.filter((skill) => !skill.disableModelInvocation);
	if (visible.length === 0) return "";
	const lines = [
		"Read named or task-matching skills; relative paths→skill directory; load needed references",
	];

	for (const skill of visible) {
		lines.push(
			`- ${skill.name}: ${skill.description} (file: ${skill.filePath})`,
		);
	}

	return lines.join("\n");
}

export interface PrepareCodexSystemPromptOptions {
	shell?: string | undefined;
	executionMode?: ExecutionMode | undefined;
	isExecActive?: (() => boolean) | undefined;
}

function createExecToolsActiveCheck(
	options: PiSystemPromptOptions,
	executionMode: ExecutionMode,
	isExecActive?: () => boolean,
): () => boolean {
	const initialSelectedTools = [...options.selectedTools];
	return () => {
		const selectedToolsEdited =
			options.selectedTools.length !== initialSelectedTools.length ||
			options.selectedTools.some(
				(name, index) => name !== initialSelectedTools[index],
			);
		return selectedToolsEdited || !isExecActive
			? hasActiveExecTools(executionMode, options.selectedTools)
			: isExecActive();
	};
}

/** Mutate Pi's current structured prompt options without forcing a full prompt replacement. */
export function prepareCodexSystemPrompt(
	options: PiSystemPromptOptions,
	config: PrepareCodexSystemPromptOptions = {},
): void {
	const executionMode = config.executionMode ?? availableExecutionMode();
	const execToolsActive = createExecToolsActiveCheck(
		options,
		executionMode,
		config.isExecActive,
	);
	const sections = (options.sections ??= {});
	delete sections["codex_runtime"];
	const renderRuntime = (replacePiScaffold: boolean) => {
		const capture = getCodeModePromptCapture(options);
		return formatRuntimeGuidelines(options, {
			executionMode,
			replacePiScaffold,
			shell: config.shell,
			customization: capture?.customizationGuidance() ?? "",
			...(replacePiScaffold ? { piPackageRoot: getPackageDir() } : {}),
		});
	};

	if (options.forceSystemPrompt !== undefined) {
		let forced = upsertOpaqueSection(
			options.forceSystemPrompt,
			"runtime_guidelines",
			renderRuntime(false),
		);
		if (execToolsActive()) forced = upsertOpaqueSection(forced, "codemode", "");
		forced = upsertOpaqueSection(forced, "codex_runtime", "");
		options.forceSystemPrompt = appendGuidance(forced, FOLLOW_THROUGH);
		return;
	}

	// Someone's own system prompt stays. Pi's default one makes way for ours.
	const replacePiScaffold =
		!options.customPrompt || options.customPrompt === FOLLOW_THROUGH;
	if (replacePiScaffold) options.customPrompt = FOLLOW_THROUGH;
	else
		options.appendSystemPrompt = appendGuidance(
			options.appendSystemPrompt,
			FOLLOW_THROUGH,
		);
	defineOwnedSection(sections, "runtime_guidelines", () =>
		renderRuntime(replacePiScaffold),
	);

	// Pi's built-in codemode runs after package extensions; return undefined while exec is active
	// so built-in MCP keeps connected servers in `mcp_servers` for PCC to project.
	let codemodeFallback: string | undefined = sections["codemode"];
	Object.defineProperty(sections, "codemode", {
		configurable: true,
		enumerable: true,
		get: () => (execToolsActive() ? undefined : codemodeFallback),
		set: (value: string | undefined) => {
			codemodeFallback = value;
		},
	});

	const previousSkills = Object.getOwnPropertyDescriptor(sections, "skills");
	if (previousSkills?.value === undefined && options.skills.length > 0) {
		defineOwnedSection(sections, "skills", () => {
			const catalog = previousSkills?.get?.call(sections);
			if (catalog !== undefined) return catalog;
			// Pi renders its own catalogue even when the selected reader is hidden.
			const piWillRender =
				options.selectedTools.includes("read") ||
				options.selectedTools.includes("bash");
			return piWillRender || execToolsActive()
				? buildSkillsContent(options.skills)
				: "";
		});
	}
}
