import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { NotesActivation } from "./activation.js";
import type { NotesOwner } from "./bridge.js";
import { NESTED_NOTE_OUTCOME, type NestedNoteOutcome } from "./fresh-notes.js";
import { registerNotesCompactionIntegration } from "./integrations.js";
import type { NotesLifecycle } from "./lifecycle.js";
import { restoreRoleGuidance } from "./model-roles.js";
import type { registerNoteSaveMarkers } from "./note-save-marker.js";
import { isNoteSave } from "./query-input.js";
import type { WindowCheckpoints } from "./window-checkpoint.js";

export function registerNotesHooks(
	pi: ExtensionAPI,
	activation: NotesActivation,
	lifecycle: NotesLifecycle,
	owner: NotesOwner,
	checkpoints: WindowCheckpoints,
	markers: ReturnType<typeof registerNoteSaveMarkers>,
) {
	pi.on("before_agent_start", (event, ctx) => {
		activation.refreshActivation(ctx);
		if (lifecycle.active) return lifecycle.beforeStart(ctx, event);
	});
	pi.on("input", async (event, ctx) => {
		activation.refreshActivation(ctx);
		if (activation.available && ctx.isIdle()) {
			try {
				await checkpoints.restore(ctx);
			} catch (error) {
				ctx.ui.notify(`Context checkpoint failed: ${String(error)}`, "error");
				return { action: "handled" };
			}
		}
		return lifecycle.active ? lifecycle.input(event, ctx) : undefined;
	});
	const nestedWrites = new Map<
		string,
		{ runId: string; windowId: string; parentCallId: string; sessionId: string }
	>();
	pi.on("tool_execution_start", (event, ctx) => {
		if (
			!lifecycle.active ||
			event.toolName !== "notes" ||
			!event.parentToolCallId ||
			!lifecycle.runId ||
			!lifecycle.windows.current
		)
			return;
		if (!isNoteSave(event.args)) return;
		const write = {
			runId: lifecycle.runId,
			windowId: lifecycle.windows.current.currentWindowId,
			parentCallId: event.parentToolCallId,
			sessionId: ctx.sessionManager.getSessionId(),
		};
		// Persist before execution: even a call omitted from Pi's bounded record
		// must prevent rollover until its completion arrives.
		pi.appendEntry(NESTED_NOTE_OUTCOME, {
			protocol: 1,
			runId: write.runId,
			windowId: write.windowId,
			callId: event.toolCallId,
			parentCallId: write.parentCallId,
			pending: true,
			saved: false,
		} satisfies NestedNoteOutcome);
		nestedWrites.set(event.toolCallId, write);
	});
	pi.on("tool_execution_end", (event, ctx) => {
		const write = nestedWrites.get(event.toolCallId);
		nestedWrites.delete(event.toolCallId);
		if (!write || write.sessionId !== ctx.sessionManager.getSessionId()) return;
		const details = event.result?.details;
		pi.appendEntry(NESTED_NOTE_OUTCOME, {
			protocol: 1,
			runId: write.runId,
			windowId: write.windowId,
			callId: event.toolCallId,
			parentCallId: write.parentCallId,
			pending: false,
			...(details?.notesCompactionRouted === true
				? { origin: "routed" as const }
				: {}),
			saved:
				!event.isError &&
				details?.notesCompaction?.saved === true &&
				details.notesCompaction.runId === write.runId,
		} satisfies NestedNoteOutcome);
	});
	pi.on("agent_before_settle", (event) => {
		if (lifecycle.active) lifecycle.outcome(event.outcome);
	});
	pi.on("agent_settled", async (event, ctx) => {
		if (!lifecycle.active) return;
		try {
			markers.record(
				ctx,
				lifecycle.windows.current?.currentWindowId,
				lifecycle.runId,
				event.aborted,
			);
			await lifecycle.settled(event, ctx);
		} catch (error) {
			ctx.ui.notify(
				`Context rollover failed: ${error instanceof Error ? error.message : String(error)}`,
				"error",
			);
		}
	});
	pi.on("turn_end", (event, ctx) => {
		const checkpoint = event.entries.some(
			(entry) => entry.type === "compaction",
		)
			? undefined
			: checkpoints.draft(ctx.sessionManager.getBranch());
		const entries = checkpoint ? [...event.entries, checkpoint] : event.entries;
		if (!lifecycle.active || lifecycle.newWindowRequests === "off")
			return checkpoint ? { entries } : undefined;
		const reminder = lifecycle.windows.reminder(
			ctx,
			event.message.role === "assistant" &&
				!ctx.signal?.aborted &&
				!["error", "length", "aborted"].includes(event.message.stopReason) &&
				event.toolResults.length > 0 &&
				pi.getActiveTools().includes("new_context")
				? lifecycle.taskBoundaryReminder
				: 0,
			!lifecycle.fresh(ctx, lifecycle.runId),
			lifecycle.taskCompletionRollover,
		);
		return reminder || checkpoint
			? {
					entries: [
						...entries,
						...(reminder
							? [lifecycle.prepareReminder?.(reminder) ?? reminder]
							: []),
					],
				}
			: undefined;
	});
	// Pi shares one context per emitContext. The first host or Notes itself
	// projects once; later handlers must keep intervening edits, not replay the cut.
	const projected = new WeakSet<ExtensionContext>();
	const project = (ctx: ExtensionContext, messages: AgentMessage[]) => {
		if (projected.has(ctx)) return messages;
		try {
			if (lifecycle.active)
				markers.bookmark(ctx, lifecycle.windows.current?.currentWindowId);
			const branch = ctx.sessionManager.getBranch();
			const result = owner.projectMessages(
				lifecycle.active ? restoreRoleGuidance(messages, branch) : messages,
				branch,
			);
			projected.add(ctx);
			return result;
		} catch (error) {
			ctx.abort();
			throw error;
		}
	};
	const stopProjection = pi.events.on(
		"pi-notes-compaction:context:v1",
		(request) => {
			if (request && typeof request === "object")
				Object.assign(request, { project });
		},
	);
	pi.on("session_shutdown", () => stopProjection());
	pi.on("context_with_system", (event, ctx) => ({
		messages: project(ctx, event.messages),
	}));
	const prepareContextWindow = registerNotesCompactionIntegration(
		pi,
		activation,
		lifecycle,
		checkpoints,
	);
	lifecycle.prepareWindow = async (ctx) => {
		activation.refreshHistorySearch(ctx, true);
		await prepareContextWindow(ctx);
	};
	pi.on("session_compact_failed", async (event, ctx) => {
		if (lifecycle.active) await lifecycle.compactFailed(event, ctx);
	});
	pi.on("session_compact", (_event, ctx) => {
		if (lifecycle.active) {
			lifecycle.windows.restore(ctx.sessionManager.getBranch());
			activation.refreshHistorySearch(ctx, true);
		}
	});
	pi.on("session_tree", (_event, ctx) => {
		lifecycle.reset(ctx);
		activation.refreshHistorySearch(ctx, true);
	});
	pi.on("agent_start", (_event, ctx) =>
		activation.refreshHistorySearch(ctx, true),
	);
	pi.on("model_select", (_event, ctx) => {
		activation.refreshActivation(ctx);
	});
}
