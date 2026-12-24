import { hasToolAudioHost } from "@howaboua/pi-codex-wire/audio";
import { validateToolArguments } from "@earendil-works/pi-ai";
import {
	getAgentDir,
	type AgentToolResult,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { CodexExtensionRuntime } from "../extension/runtime.ts";
import { getCodeModeExtensionToolSnapshot } from "../code-mode-extension-tools.ts";
import {
	type CodeModeRegistration,
	registerCodeModeTools,
	registerCustomTools,
} from "../tools/code-mode/tools.ts";
import type { ProgrammaticCodeModeToolDefinition } from "../tools/code-mode/types.ts";
import { createApplyPatchTool } from "../tools/apply-patch/tool.ts";
import { createExecCommandTool } from "../tools/exec/command-tool.ts";
import { createWriteStdinTool } from "../tools/exec/write-stdin-tool.ts";
import {
	createViewMediaTool,
	viewedMediaBlocks,
} from "../tools/view-media/tool.ts";
import { createImageDescription } from "../tools/view-media/description.ts";
import { supportsViewImageInputs } from "./prompt/model-support.ts";
import { resolveAdapterRuntimePlanForState } from "./activation/runtime-plan.ts";
import {
	EDIT_REPLACED_PI_TOOL_NAMES,
	hasActiveExecTools,
	NESTED_ADAPTER_TOOL_NAMES,
	SHELL_REPLACED_PI_TOOL_NAMES,
	VIEW_MEDIA_TOOL_NAME,
} from "./activation/tool-set.ts";
import {
	codeModeImageResult,
	toNestedTool,
} from "./code-mode/nested-tool-adapter.ts";
import { recoverExecCalls, replayableExecCalls } from "../shared/exec-call.ts";
import { resolveProtectedOutputScope } from "../tools/code-mode/protected-output.ts";
import { appendRemoteDelivery } from "../tools/code-mode/protected-delivery.ts";
import { createPiCodeModeBridge } from "./code-mode/pi-tools.ts";
import { modelsTool } from "./code-mode/models-tool.ts";
import { notebookIsOn } from "../notebook/project.ts";
import { recordNativeNestedSelection } from "./activation/native-nested-selection.ts";

const LONG_RUNNING_TOOL_OUTER_YIELD_MS = 1_800_000;
// Only the Pi-loaded entry can resolve SDK aliases, not native imports of /code-mode.
const pccHooks = { validateToolArguments };

export async function registerCodexCodeMode(
	pi: ExtensionAPI,
	runtime: CodexExtensionRuntime,
): Promise<CodeModeRegistration> {
	let callableNames: ReadonlySet<string> = new Set();
	const piTools = createPiCodeModeBridge(pi);
	const isActive = (ctx: unknown) => {
		const plan = resolveAdapterRuntimePlanForState(
			ctx as ExtensionContext,
			runtime.state,
		);
		return hasActiveExecTools(plan.kind, pi.getActiveTools());
	};
	const customToolsRuntime = await registerCustomTools(pi, undefined, {
		isActive,
	});
	const programmaticRuntime = await registerCodeModeTools(pi, {
		prepareLoadout: (loadout) => {
			callableNames = new Set(loadout.callable.map(({ name }) => name));
			if (
				!hasActiveExecTools(
					runtime.state.appliedRuntimeKind,
					loadout.declared.map(({ name }) => name),
				)
			)
				return undefined;
			const nativeSearch = pi
				.getAllTools()
				.some(
					(tool) =>
						tool.name === "tool_search" &&
						tool.sourceInfo?.path === "builtin:tool-search",
				);
			// Keep the Pi selection intact for resume and model switches.
			// If a replacement is not callable, keep the selected Pi tool usable.
			const changes = piTools.prepareLoadout(loadout, [
				...(callableNames.has("exec_command")
					? SHELL_REPLACED_PI_TOOL_NAMES
					: []),
				...(callableNames.has("apply_patch")
					? EDIT_REPLACED_PI_TOOL_NAMES
					: []),
				...NESTED_ADAPTER_TOOL_NAMES,
				"codemode",
				...(nativeSearch ? ["tool_search"] : []),
			]);
			runtime.state.hiddenCodeModeToolNames = changes.hiddenDeclarations;
			return changes;
		},
		refreshBeforePrompt: (ctx) => {
			getCodeModeExtensionToolSnapshot(
				pi,
				ctx as ExtensionContext | undefined,
				{
					refreshGates: true,
					eligibleTopLevelNames:
						runtime.state.previousToolNames ?? pi.getActiveTools(),
				},
			);
		},
		getTools: (ctx) => {
			const context = ctx as ExtensionContext | undefined;
			const extensions = getCodeModeExtensionToolSnapshot(pi, context, {
				eligibleTopLevelNames:
					runtime.state.previousToolNames ?? pi.getActiveTools(),
			});
			// Gemini’s provider takes the original file instead of frames.
			const providerViewsMedia = extensions.tools.some(
				(tool) => tool.name === VIEW_MEDIA_TOOL_NAME,
			);
			return [
				...createNestedTools(
					pi,
					runtime,
					context
						? callableNames
						: new Set(pi.getAllTools().map(({ name }) => name)),
					context,
					providerViewsMedia,
				),
				...extensions.tools,
				...piTools.getTools(extensions.allToolNames),
			];
		},
		isActive,
		opaqueResultScope: (ctx) => resolveProtectedOutputScope(ctx),
		lazyOpaqueResultScope: () => true,
		deliverOpaqueResponse: (response, callId, scope, ctx) =>
			appendRemoteDelivery(pi, response, callId, scope, ctx),
		executionClientOptions: () => ({
			maxHeapMiB: runtime.state.config.notebook.maxHeapMiB,
			agentDir: getAgentDir(),
			usesNotebook: (ctx) => notebookIsOn(ctx, runtime.state),
		}),
		providesRenderers: true,
		toolDetails: () => runtime.state.config.ui.toolDetails,
	});
	pi.on("message_end", ({ message }, ctx) => {
		// Pi has already saved the system loadout, but not this new tree node.
		if ((message.role === "user" || message.role === "custom") && isActive(ctx))
			recordNativeNestedSelection(pi, ctx);
		if (message.role !== "assistant" || !isActive(ctx)) return;
		const content = recoverExecCalls(message.content);
		return content ? { message: { ...message, content } } : undefined;
	});
	pi.on("context_with_system", ({ messages }) => {
		let changed = false;
		const history = messages.map((message) => {
			if (message.role !== "assistant") return message;
			const content = replayableExecCalls(message.content);
			if (!content) return message;
			changed = true;
			return { ...message, content };
		});
		return changed ? { messages: history } : undefined;
	});
	pi.on("session_shutdown", ({ reason }, ctx) => {
		// Reload keeps live edits, including a deliberate view_media deselection
		// before the next saved turn. Leave unsaved additions to Pi.
		if (
			reason === "reload" &&
			isActive(ctx) &&
			!pi.getActiveTools().includes(VIEW_MEDIA_TOOL_NAME)
		)
			recordNativeNestedSelection(pi, ctx);
	});
	return {
		prepare: programmaticRuntime.prepare,
		getTools: (ctx) => programmaticRuntime.getTools(ctx),
		getPromptTools: (ctx) => programmaticRuntime.getPromptTools(ctx),
		bindingStatus: (ctx) => programmaticRuntime.bindingStatus(ctx),
		shutdownHost: () => programmaticRuntime.shutdownHost(),
		async shutdown() {
			await programmaticRuntime.shutdown();
			await customToolsRuntime.shutdown();
		},
	};
}

function createNestedTools(
	pi: ExtensionAPI,
	runtime: CodexExtensionRuntime,
	toolNames: ReadonlySet<string>,
	ctx?: ExtensionContext,
	providerViewsMedia = false,
): ProgrammaticCodeModeToolDefinition[] {
	const describeImagesForTextModels = createImageDescription(
		pi,
		runtime.state.config.tools,
	);
	const options = {
		promptSnippet: false,
		customRendering: runtime.state.config.ui.toolRenaming,
		showOutputWhenCollapsed: true,
	};
	const textOutput = runtime.state.config.notebook.plainCommandOutput
		? { textOutput: "plain-command" as const }
		: { textOutput: "command" as const };
	const tools: ProgrammaticCodeModeToolDefinition[] = [
		{
			...toNestedTool(modelsTool, "tools.models({})", {
				pccHooks,
				deferLoading: true,
				discoverWhenDeferred: true,
				resultValue: (result) => result.structuredContent,
			}),
			discovery: "empty",
		},
		toNestedTool(
			createApplyPatchTool({
				promptSnippet: false,
				showDiffWhenCollapsed:
					runtime.state.config.ui.toolDetails === "preview",
			}),
			"tools.apply_patch(patch)",
			{
				pccHooks,
				kind: "freeform",
				promptGuidelines: [
					"Wrap in *** Begin Patch / *** End Patch. Actions: *** Add File: path (+ on every line) | *** Update File: path | *** Delete File: path",
					"*** Move to: path follows its Update File header immediately; include a nonempty @@ hunk (one unchanged context line for a pure move)",
					"Update hunks MUST follow file order and MUST NOT overlap, including context; merge overlapping hunks. Headers: @@, @@ <exact code line> or @@ -5,6 +5,7 @@. Copy exact context; reread changed files before patching",
					"One patch per file; split oversized patches serially. Batch independent files with Promise.allSettled",
					"Use for targeted edits. Reserve shell/Python for formatting and bulk rewrites. " +
						"Related patches → finish before formatting; changed context can make patches fail",
				],
				prepareInput(input) {
					if (typeof input !== "string")
						throw new Error("apply_patch expects a patch string");
					return { input };
				},
			},
		),
		toNestedTool(
			createExecCommandTool(runtime.tracker, runtime.sessions, options),
			"tools.exec_command({ cmd: string, workdir?: string, shell?: string, tty?: boolean, yield_time_ms?: number, max_output_tokens?: number, login?: boolean })",
			{
				pccHooks,
				yieldTimeMs: LONG_RUNNING_TOOL_OUTER_YIELD_MS,
				promptGuidelines: [
					"Filter large output at the source",
					"Use tty=true when the process needs input",
					"Check PI_* env vars for current model and session details",
					"Returns { output: string, session_id?: number, exit_code?: number }",
				],
				...textOutput,
				resultValue(result) {
					const details = result.details;
					if (result.content.some((item) => item.type === "image")) {
						const outputHint = isExecResult(details)
							? details.output
							: result.content
									.filter((item) => item.type === "text")
									.map((item) => item.text)
									.join("\n") || undefined;
						return codeModeImageResult(result, outputHint);
					}
					if (isExecResult(details)) return projectExecResult(details);
					return (
						result.content
							.filter(
								(item): item is { type: "text"; text: string } =>
									item.type === "text",
							)
							.map((item) => item.text)
							.join("\n") || "(no output)"
					);
				},
			},
		),
		toNestedTool(
			createWriteStdinTool(runtime.sessions, options),
			"tools.write_stdin({ session_id: number, chars?: string, yield_time_ms?: number, max_output_tokens?: number, terminate?: boolean })",
			{
				pccHooks,
				yieldTimeMs: LONG_RUNNING_TOOL_OUTER_YIELD_MS,
				promptGuidelines: [
					"To stop your process, pass only session_id and terminate: true",
				],
				...textOutput,
				resultValue(result) {
					return isExecResult(result.details)
						? projectExecResult(result.details)
						: undefined;
				},
			},
		),
	];
	// Renderer discovery has no live context; restored rows still need their renderer.
	const seesImages = !ctx || supportsViewImageInputs(ctx.model);
	const hearsAudio = !ctx || hasToolAudioHost(pi, ctx);
	if (
		!providerViewsMedia &&
		(seesImages || hearsAudio || describeImagesForTextModels)
	)
		tools.push(
			toNestedTool(
				createViewMediaTool(pi, {
					describeForTextModels: describeImagesForTextModels,
					promptSnippet: false,
					customRendering: runtime.state.config.ui.toolRenaming,
				}),
				seesImages || hearsAudio
					? 'tools.view_media({ path: string, resolution?: "low" | "medium" | "high" | "original", start?: number, end?: number, fps?: number, modalities?: ("frames" | "audio")[] })'
					: "tools.view_media({ path: string })",
				{
					pccHooks,
					promptGuidelines: ["Pass the result to content()"],
					resultValue: viewedMediaBlocks,
				},
			),
		);
	if (
		ctx &&
		resolveAdapterRuntimePlanForState(ctx, runtime.state).autoReasoning
	) {
		tools.push(
			toNestedTool(
				{
					...runtime.autoReasoning.tool,
					description: "Adjust effort for the current task",
				},
				'tools.change_reasoning({ level: "low" | "medium" | "high" | "xhigh" | "max" })',
				{
					pccHooks,
					promptGuidelines: [runtime.autoReasoning.guidance()],
				},
			),
		);
	}
	return tools.filter((tool) => toolNames.has(tool.name));
}

function isExecResult(
	details: AgentToolResult<unknown>["details"],
): details is Record<string, unknown> & { output: string } {
	return Boolean(
		details &&
		typeof details === "object" &&
		"output" in details &&
		typeof details.output === "string",
	);
}

function projectExecResult(
	details: Record<string, unknown> & { output: string },
): Record<string, unknown> {
	return {
		output: details.output,
		...(details["exit_code"] !== undefined
			? { exit_code: details["exit_code"] }
			: {}),
		...(details["session_id"] !== undefined
			? { session_id: details["session_id"] }
			: {}),
		...(details["truncated"]
			? {
					truncated: true,
					...(details["original_token_count"] !== undefined
						? { original_token_count: details["original_token_count"] }
						: {}),
				}
			: {}),
	};
}
