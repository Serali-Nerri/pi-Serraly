import { randomUUID } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	CODEX_DEVELOPER_MESSAGE_TYPE,
	isCodexDeveloperMessageDetails,
	type CodexDeveloperMessageDetails,
} from "../developer-messages.ts";
import type { CodeModeRegistration } from "../tools/code-mode/tools.ts";
import {
	EXECUTION_MODE_LABELS,
	type ExecutionMode,
} from "./activation/execution-mode.ts";
import type { AdapterState } from "./activation/state.ts";
import { notebookBriefing } from "../notebook/project.ts";

export const BINDING_STATUS_TYPE = "vm-binding-status";
/** Older sessions still show what the previous notebooks reported. */
export const BINDING_STATUS_ENTRY_TYPES = [
	BINDING_STATUS_TYPE,
	"codex-notebook-status",
] as const;

interface BindingStatus extends CodexDeveloperMessageDetails {
	content: string;
	title: string;
}

export function readBindingStatus(value: unknown): BindingStatus {
	if (
		!isCodexDeveloperMessageDetails(value) ||
		!("content" in value) ||
		typeof value.content !== "string" ||
		!value.content.trim() ||
		!("title" in value) ||
		typeof value.title !== "string" ||
		!value.title.trim()
	)
		throw new Error("Malformed persisted binding status");
	return { ...value, content: value.content, title: value.title };
}

/** A status sample belongs to this runtime lifecycle, and is reusable only while visible. */
export async function recordBindingStatus(
	pi: Pick<ExtensionAPI, "appendEntry">,
	ctx: ExtensionContext,
	state: Pick<AdapterState, "bindingStatus" | "config" | "executionMode">,
	messages: readonly AgentMessage[],
	codeMode: Pick<CodeModeRegistration, "bindingStatus">,
): Promise<boolean> {
	const previous = state.bindingStatus;
	const previousVisible =
		previous &&
		messages.some(
			(message) =>
				message.role === "custom" &&
				(message.customType === BINDING_STATUS_TYPE ||
					message.customType === CODEX_DEVELOPER_MESSAGE_TYPE) &&
				isCodexDeveloperMessageDetails(message.details) &&
				message.details.id === previous.id,
		);
	if (previousVisible) return false;
	if (ctx.signal?.aborted) return false;
	const notebook = await notebookBriefing(ctx, state);
	if (ctx.signal?.aborted) return false;
	const sample = await sampleBindings(ctx, state.executionMode, codeMode);
	if (!sample || (!sample.reset && ctx.signal?.aborted)) return false;
	const { content, title } = sample;
	const status: BindingStatus = {
		protocol: 1,
		id: randomUUID(),
		content: [notebook, content].filter(Boolean).join("\n\n"),
		title: notebook ? "PCC Notebook and " + title : title,
	};
	// Durable at admission even during a live run; entry rendering owns the same UI notice.
	pi.appendEntry(BINDING_STATUS_TYPE, status);
	state.bindingStatus = { id: status.id, notebook };
	return true;
}

/** The next request lists the notebook again when it changed since the last turn. */
export async function forgetChangedNotebook(
	ctx: ExtensionContext,
	state: Pick<AdapterState, "bindingStatus" | "config" | "executionMode">,
): Promise<void> {
	const known = state.bindingStatus;
	if (known && known.notebook !== (await notebookBriefing(ctx, state)))
		state.bindingStatus = undefined;
}

async function sampleBindings(
	ctx: ExtensionContext,
	mode: ExecutionMode,
	codeMode: Pick<CodeModeRegistration, "bindingStatus">,
): Promise<
	(Pick<BindingStatus, "title" | "content"> & { reset?: boolean }) | undefined
> {
	try {
		const status = await codeMode.bindingStatus(ctx);
		return {
			title: `${EXECUTION_MODE_LABELS[mode]} ${status.reset ? "reset" : "bindings"}`,
			...status,
		};
	} catch (error) {
		if (ctx.signal?.aborted) return;
		return {
			title: `${EXECUTION_MODE_LABELS[mode]} bindings unavailable`,
			content: `exec bindings could not be inspected: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
}
