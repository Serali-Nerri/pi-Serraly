import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isNotebookExecutionMode } from "../../adapter/activation/execution-mode.ts";
import { prepareCodeModeToolsPrompt } from "./execution-prompt.js";
import type { SharedCodeModeRuntime } from "../execution/runtime.js";
import type { registerPublicCodeModeTools } from "./public-tools.ts";

export function registerCodeModeEvents(
	pi: ExtensionAPI,
	runtime: SharedCodeModeRuntime,
	publicTools: ReturnType<typeof registerPublicCodeModeTools>,
): void {
	pi.on("session_start", () => {
		runtime.resetPromptTools();
		runtime.clearOpaqueResults();
		publicTools.clearWaitAttempts();
	});
	pi.on("model_select", () => {
		runtime.resetPromptTools();
		runtime.clearOpaqueResults();
	});
	pi.on("session_shutdown", () => {
		runtime.clearOpaqueResults();
		publicTools.clearWaitAttempts();
	});
	pi.on("before_agent_start", (event, ctx) => {
		const activeProviders = runtime.activeProviders(ctx);
		if (activeProviders.length === 0) return undefined;
		publicTools.prepare(ctx, event.systemPromptOptions.toolSnippets);
		const executionKind = runtime.executionKind(ctx);
		const requiredTools = isNotebookExecutionMode(executionKind)
			? ["exec", "wait", "notebook"]
			: ["exec", "wait"];
		void runtime.prepare(ctx)?.catch(() => undefined);
		const documentationPath = activeProviders.find(
			(provider) => provider.documentationPath,
		)?.documentationPath;
		runtime.refreshBeforePrompt(ctx);
		const promptTools = runtime.collectPromptTools(ctx);
		prepareCodeModeToolsPrompt(
			event.systemPromptOptions,
			promptTools,
			documentationPath,
			() =>
				requiredTools.every((name) =>
					event.systemPromptOptions.selectedTools.includes(name),
				),
			executionKind,
			runtime.heavySystemPromptOverwrite(ctx),
		);
		return undefined;
	});
}
