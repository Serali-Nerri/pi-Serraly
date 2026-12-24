import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { CodexConversionConfig } from "../adapter/activation/config.ts";
import {
	registerApplyPatchResultEvent,
	createApplyPatchTool,
} from "../tools/apply-patch/tool.ts";
import { createExecCommandTool } from "../tools/exec/command-tool.ts";
import { createWriteStdinTool } from "../tools/exec/write-stdin-tool.ts";
import { createViewMediaTool } from "../tools/view-media/tool.ts";
import { VM_AUDIO_RESULT_MAX } from "../tools/vm-mode/limits.ts";
import { createImageDescription } from "../tools/view-media/description.ts";
import { modelsTool } from "../adapter/code-mode/models-tool.ts";
import type { CodexExtensionRuntime } from "./runtime.ts";

export interface CodexToolRegistration {
	applyConfig(config: CodexConversionConfig): void;
}

export function registerCodexTools(
	pi: ExtensionAPI,
	runtime: CodexExtensionRuntime,
): CodexToolRegistration {
	registerApplyPatchResultEvent(pi);
	pi.registerTool(runtime.autoReasoning.tool);
	pi.registerTool(modelsTool);
	const renderOptions = (config: CodexConversionConfig) => ({
		customRendering: config.ui.toolRenaming,
	});
	// PCC selects these explicitly. Pi must not add them back on reload.
	const coreLoadout = { defaultActive: false };
	const registerCore = (config: CodexConversionConfig) => {
		pi.registerTool({
			...createApplyPatchTool({
				showDiffWhenCollapsed: config.ui.toolDetails === "preview",
			}),
			...coreLoadout,
		});
		pi.registerTool({
			...createExecCommandTool(runtime.tracker, runtime.sessions, {
				...renderOptions(config),
				showOutputWhenCollapsed: true,
			}),
			...coreLoadout,
		});
		pi.registerTool({
			...createWriteStdinTool(runtime.sessions, {
				showOutputWhenCollapsed: true,
			}),
			...coreLoadout,
		});
		pi.registerTool({
			...createViewMediaTool(pi, {
				describeForTextModels: createImageDescription(pi, config.tools),
				...renderOptions(config),
				nestedResultLimit: () =>
					runtime.state.executionMode === "vm"
						? VM_AUDIO_RESULT_MAX
						: undefined,
			}),
			...coreLoadout,
		});
	};
	registerCore(runtime.state.config);
	return {
		applyConfig(config) {
			registerCore(config);
			runtime.sessions.setBaseEnv({ ...process.env });
		},
	};
}
