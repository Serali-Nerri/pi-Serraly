import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { isCodeBindingsExecutionMode } from "../adapter/activation/execution-mode.ts";
import {
	isAdapterRuntime,
	resolveAdapterRuntimePlanForState,
} from "../adapter/activation/runtime-plan.ts";
import {
	hiddenCodeModeToolNames,
	REPLACED_PI_TOOL_NAMES,
} from "../adapter/activation/tool-set.ts";
import { codeModeGlobalName } from "../tools/code-mode/tool-identity.ts";
import type { CodeModeRegistration } from "../tools/code-mode/tools.ts";
import type { CodexExtensionRuntime } from "./runtime.ts";
import type { CodexUiController } from "./ui.ts";
import { createCodexSessionLifecycle } from "./session-lifecycle.ts";
import { createCodexTurnLifecycle } from "./turn-lifecycle.ts";
import { registerToolkitCompaction } from "./compaction-lifecycle.ts";
import { registerCodexShellLifecycle } from "./shell-lifecycle.ts";

function commandArg(args: unknown): string | undefined {
	if (
		!args ||
		typeof args !== "object" ||
		!("cmd" in args) ||
		typeof args.cmd !== "string"
	)
		return undefined;
	return args.cmd;
}

function isToolCallOnlyAssistantMessage(message: unknown): boolean {
	if (
		!message ||
		typeof message !== "object" ||
		!("role" in message) ||
		message.role !== "assistant"
	)
		return false;
	if (
		!("content" in message) ||
		!Array.isArray(message.content) ||
		message.content.length === 0
	)
		return false;
	return message.content.every(
		(item) =>
			typeof item === "object" &&
			item !== null &&
			"type" in item &&
			item.type === "toolCall",
	);
}

export function registerCodexEvents(
	pi: ExtensionAPI,
	runtime: CodexExtensionRuntime,
	ui: CodexUiController,
	codeMode: CodeModeRegistration,
): void {
	const { state, tracker, sessions } = runtime;
	const adapterActiveForModel = (model: ExtensionContext["model"]) =>
		isAdapterRuntime(resolveAdapterRuntimePlanForState({ model }, state));
	const session = createCodexSessionLifecycle(pi, runtime, ui, codeMode);
	const shells = registerCodexShellLifecycle(pi, sessions, (ctx) =>
		adapterActiveForModel(ctx.model),
	);
	const turn = createCodexTurnLifecycle(pi, runtime, codeMode, session, shells);
	registerToolkitCompaction(pi, state, codeMode);
	sessions.onSessionExit((sessionId) =>
		tracker.recordSessionFinished(sessionId),
	);

	pi.on("session_start", session.start);
	pi.on("session_start", turn.resetDeveloperCarriers);
	pi.on("model_select", session.modelSelected);
	pi.on("session_tree", session.tree);
	pi.on("message_start", async (event) => {
		if (
			event.message.role !== "toolResult" &&
			!isToolCallOnlyAssistantMessage(event.message)
		)
			tracker.resetExplorationGroup();
	});
	pi.on("tool_execution_start", async (event) => {
		if (event.toolName !== "exec_command") {
			tracker.resetExplorationGroup();
			return;
		}
		const command = commandArg(event.args);
		if (command) tracker.recordStart(event.toolCallId, command);
	});
	pi.on("tool_execution_end", async (event) => {
		if (event.toolName === "exec_command") tracker.recordEnd(event.toolCallId);
	});
	pi.on("session_shutdown", session.shutdown);
	pi.on("input", turn.input);
	pi.on("before_agent_start", turn.beforeAgentStart);
	pi.on("agent_start", turn.agentStarted);
	pi.on("agent_settled", turn.agentSettled);
	pi.on("context_with_system", turn.contextWithSystem);
	pi.on("before_provider_request", turn.beforeProviderRequest);
	pi.on("tool_call", (event) => {
		if (event.parentToolCallId !== undefined) return;
		const hidden = hiddenCodeModeToolNames(state, pi.getActiveTools());
		if (!hidden.includes(event.toolName)) return;
		if (REPLACED_PI_TOOL_NAMES.includes(event.toolName))
			return {
				block: true,
				reason: `${event.toolName} is hidden in exec mode. Use exec with tools.exec_command or tools.apply_patch instead.`,
			};
		if (event.toolName === "codemode" || event.toolName === "tool_search")
			return {
				block: true,
				reason: `${event.toolName} is hidden in exec mode. Use exec and inspect ALL_TOOLS instead.`,
			};
		return {
			block: true,
			reason: `${event.toolName} is not a top-level tool in exec mode. Call via exec: await tools.${codeModeGlobalName(event.toolName)}(...)`,
		};
	});
	pi.on("tool_result", (event) => {
		if (
			event.toolName === "exec" &&
			event.details &&
			typeof event.details === "object" &&
			"vmReset" in event.details &&
			event.details.vmReset === true &&
			isCodeBindingsExecutionMode(state.bindingStatus?.kind)
		)
			state.bindingStatus = undefined;
	});
}
