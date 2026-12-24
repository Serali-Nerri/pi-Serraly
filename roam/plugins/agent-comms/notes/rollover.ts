import type { Context } from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { CheckpointRequestEntry } from "../notices.ts";
import { commsPlugin } from "../plugin.ts";
import {
	CompactionTask,
	defineTask,
	GenerationTask,
	hook,
	InboxDoc,
	LiveDoc,
	ResetEntry,
	type Conversation,
	ConversationBusy,
	type ConversationId,
	type EntryId,
	type TaskId,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import type { RolloverTailMode } from "../contract.ts";
import {
	checkpointRound,
	ensureWindow,
	freshForRequest,
	handoffText,
	NotesState,
	rolloverMessages,
	WindowState,
} from "./notes-engine.ts";
import { keepOnlyTail } from "./tail.ts";

type Policy = {
	normalCompaction: boolean;
	enabled: boolean;
	noteSaveMarkers: boolean;
	taskCompletionRollover: boolean;
	idleMinutes: number;
	tail: RolloverTailMode;
};
type Deadline = { answer: EntryId; minutes: number; until: number };

/** Check and cut in one Durable transaction. Never enqueue a reset behind newer input. */
async function resetAfter(
	tx: Tx,
	id: ConversationId,
	answer: EntryId,
	tail: RolloverTailMode,
	now: number,
) {
	if ((await tx.latestEntryId(id)) !== answer) return;
	const live = await tx.doc(LiveDoc, id);
	if (
		live.run ||
		live.compactions?.length ||
		(await tx.doc(InboxDoc, id)).items.length
	)
		return;
	const window = await ensureWindow(tx, id, now);
	const catalog = await tx.doc(NotesState, id);
	const messages = await rolloverMessages(tx, id, window, catalog, tail);
	if (!messages) return;
	await tx.appendEntry(ResetEntry, id, {
		head: "self",
		model: [
			{ role: "user", content: handoffText("wait"), timestamp: now },
			...messages,
		],
	});
}

/** Ask for the notes `/compact` needs and wait for the reply, as the terminal does. */
async function requestCheckpoint(
	conv: Conversation,
	task: TaskId,
	instructions: string | undefined,
	ctx: Context,
) {
	const guidance = instructions?.trim();
	const request = [
		"<context_window_reminder>",
		"Save task state in notes, then finish reply. Older messages are removed after your reply; do not call new_context.",
		"</context_window_reminder>",
		...(guidance ? ["", "Checkpoint guidance:", guidance] : []),
	].join("\n");
	try {
		const submission = await conv.submit(
			{
				...inputDraft(
					{ kind: "plugin", plugin: commsPlugin.name, name: "Comms" },
					request,
					[],
					{
						kind: CheckpointRequestEntry.kind,
						data: guidance ? { instructions: guidance } : {},
					},
				),
				whenBusy: "reject",
				// A restart asks the hook again. Wait for the same reply.
				requestId: "compact:" + task,
			},
			ctx,
		);
		await submission.wait(ctx);
	} catch (error) {
		// Someone wrote first. Their message matters more than compacting.
		if (!(error instanceof ConversationBusy)) throw error;
	}
}

export function automaticRollover(
	policy: () => Policy,
	conversation: (
		id: ConversationId,
		ctx: Context,
	) => Promise<Conversation | undefined>,
	refreshMarkers: () => void,
) {
	const idle = defineTask<Deadline, { phase: "wait" | "check" }, null>({
		name: "howaboua.comms.idle-rollover",
		version: 1,
		initial: () => ({ phase: "wait" }),
		phases: {
			wait: async (task, runtime, ctx) =>
				runtime.sleepUntil(task.input.until, { phase: "check" }, ctx),
			check: async (task, runtime, ctx) => {
				await runtime.commit(async (tx) => {
					const current = policy();
					if (current.enabled && current.idleMinutes === task.input.minutes)
						await resetAfter(
							tx,
							runtime.conversationId,
							task.input.answer,
							current.tail,
							runtime.now(),
						);
					return {
						status: "terminal",
						outcome: { status: "completed", result: null },
					} as const;
				}, ctx);
				if (policy().noteSaveMarkers) refreshMarkers();
			},
		},
		abort: async (_task, runtime, ctx) => {
			await runtime.commit(
				() =>
					({
						status: "terminal",
						outcome: { status: "aborted", reason: "cancelled" },
					}) as const,
				ctx,
			);
		},
	});
	const after = hook(GenerationTask, {
		async onRunEnd(end, api, ctx) {
			if (!end.first) return;
			const id = api.conversationId;
			const conv = await conversation(id, ctx);
			if (!conv) return;
			await conv.commit(async (tx) => {
				const state = await tx.doc(WindowState, id);
				delete state.savedAnswer;
				if (
					policy().noteSaveMarkers &&
					end.kind === "answered" &&
					end.reason === "answer" &&
					!end.cut &&
					state.window &&
					(await tx.latestEntryId(id)) === end.answer
				) {
					const round = await checkpointRound(
						tx,
						id,
						state.window,
						await tx.doc(NotesState, id),
					);
					if (round && round >= end.first) state.savedAnswer = end.answer;
				}
				const pending = state.completion;
				if (!pending || pending.first !== end.first) return;
				delete state.completion;
				const settings = policy();
				if (
					!settings.enabled ||
					!settings.taskCompletionRollover ||
					end.kind !== "answered" ||
					end.cut ||
					end.reason !== "answer"
				)
					return;
				const task = await tx.task(pending.task);
				if (
					task?.state.status !== "terminal" ||
					task.state.outcome.status !== "completed"
				)
					return;
				await resetAfter(
					tx,
					id,
					end.answer, // Asked for by the agent, so nothing is carried, as in the terminal.
					"off",
					api.now(),
				);
			}, ctx);
			if (policy().noteSaveMarkers) refreshMarkers();
		},
		async afterRun(run, api, ctx) {
			const current = policy();
			if (!current.enabled || !current.idleMinutes || run.reason !== "answer")
				return;
			const conv = await conversation(api.conversationId, ctx);
			if (!conv) return;
			await conv.commit(async (tx) => {
				const settings = policy();
				if (!settings.enabled || !settings.idleMinutes) return;
				const catalog = await tx.doc(NotesState, api.conversationId);
				if (
					!catalog.lastWrite ||
					(await tx.latestEntryId(api.conversationId)) !== run.answer
				)
					return;
				const state = await tx.doc(WindowState, api.conversationId);
				if (
					state.idleAnswer === run.answer ||
					!state.window ||
					!(await rolloverMessages(
						tx,
						api.conversationId,
						state.window,
						catalog,
						settings.tail,
					))
				)
					return;
				// An afterRun hook can replay if the generation restarts before its final commit.
				state.idleAnswer = run.answer;
				const minutes = settings.idleMinutes;
				await tx.createTask(
					idle,
					{ answer: run.answer, minutes, until: api.now() + minutes * 60000 },
					{ ownership: { kind: "conversation" }, background: true },
				);
			}, ctx);
		},
	});
	const compact = hook(CompactionTask, {
		async beforeCompact({ reason, instructions, firstKept }, api, ctx) {
			const current = policy();
			if (!current.enabled || current.normalCompaction || reason === "overflow")
				return;
			if (reason === "threshold") return { kind: "decline" };
			const id = api.conversationId;
			const conv = await conversation(id, ctx);
			if (!conv) return { kind: "decline" };
			const cut = (guidance?: string) =>
				conv.commit(async (tx) => {
					const window = await ensureWindow(tx, id, api.now());
					const catalog = await tx.doc(NotesState, id);
					const { run } = await tx.doc(LiveDoc, id);
					// Mid-run, later rounds may hold work the notes don't cover.
					// A run keeps its place for a moment after it answers.
					if (run && !run.afterRun)
						return {
							working: true,
							summary: (await freshForRequest(tx, id, window, catalog))
								? handoffText("compact", guidance)
								: undefined,
						};
					const tail = await rolloverMessages(
						tx,
						id,
						window,
						catalog,
						current.tail,
					);
					if (tail) await keepOnlyTail(tx, id, firstKept, tail);
					return {
						working: false,
						summary: tail && handoffText("compact", guidance),
					};
				}, ctx);
			let { summary, working } = await cut(instructions);
			if (!summary && !working) {
				await requestCheckpoint(conv, api.taskId, instructions, ctx);
				summary = (await cut()).summary;
			}
			return summary ? { kind: "summary", summary } : { kind: "decline" };
		},
	});
	return { idle, after, compact };
}
