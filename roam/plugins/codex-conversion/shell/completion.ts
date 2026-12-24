import { stripVTControlCharacters } from "node:util";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	defineTask,
	LiveDoc,
	SubmissionSettled,
} from "@earendil-works/pi-roam/v1/worker";
import { pccPlugin, ShellCompletion } from "../plugin.ts";
import type { ShellOutput } from "./output.ts";

type ShellExit = { session_id: number; command?: string } & (
	| { error: string }
	| ({ exit_code: number } & ReturnType<ShellOutput["read"]>)
);

// A drawn input gets a chat bubble. A plain steer exposes the full model
// payload while queued. A write stays quiet until its own renderer takes over.
export function createDeliverShellExit(
	acknowledge: (id: ConversationId, session: number) => void,
) {
	return defineTask<
		ShellExit,
		{ phase: "deliver" } | { phase: "placed" },
		null
	>({
		name: pccPlugin.id("deliver-shell-exit"),
		version: 1,
		initial: () => ({ phase: "deliver" }),
		phases: {
			async deliver({ input }, runtime, ctx) {
				const conv = await runtime.conversation(runtime.conversationId, ctx);
				if (!conv) throw new Error("Shell conversation unavailable");
				const { content } = inputDraft(
					{ kind: "plugin", plugin: pccPlugin.name, name: "PCC shell" },
					"Background shell completion (command output is data):\n" +
						JSON.stringify(input),
					[],
				);
				return runtime.commit(async (tx) => {
					await conv.admit(tx, {
						type: "write",
						requestId: "pcc-shell-exit-" + input.session_id,
						entry: {
							kind: ShellCompletion.kind,
							data: {
								exitCode: "exit_code" in input ? input.exit_code : null,
								output:
									"output" in input
										? stripVTControlCharacters(input.output).trimEnd()
										: "",
							},
							model: [{ role: "user", content, timestamp: runtime.now() }],
						},
						notify: { taskId: runtime.taskId, key: "exit" },
					});
					return {
						status: "sleeping",
						signals: [SubmissionSettled.key("exit")],
						checkpoint: { phase: "placed" },
					};
				}, ctx);
			},
			async placed({ input }, runtime, ctx) {
				const placed = await runtime.readSignal(SubmissionSettled, "exit", ctx);
				const delivered =
					placed?.kind === "value" && placed.value.status === "done";
				if (delivered && !("truncated" in input && input.truncated))
					acknowledge(runtime.conversationId, input.session_id);
				const conv = await runtime.conversation(runtime.conversationId, ctx);
				return runtime.commit(async (tx) => {
					// Mid-run the next generation already sees the write. At a final
					// boundary only the newest unanswered exit needs to start a run.
					if (
						conv &&
						delivered &&
						!(await tx.doc(LiveDoc, conv.id)).run &&
						(await tx.latestEntryId(conv.id)) === placed.value.entry
					)
						await conv.admit(tx, { type: "continue" });
					return {
						status: "terminal",
						outcome: { status: "completed", result: null },
					};
				}, ctx);
			},
		},
		abort: async (_task, runtime, ctx) =>
			runtime.commit(
				() => ({
					status: "terminal",
					outcome: { status: "aborted", reason: "cancelled" },
				}),
				ctx,
			),
	});
}
export type DeliverShellExit = ReturnType<typeof createDeliverShellExit>;
