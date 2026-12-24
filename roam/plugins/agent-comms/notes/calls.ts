import {
	type ConversationId,
	type TaskId,
	ToolTask,
	type ToolTaskInput,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";

/** The model's own call behind `taskId`, through any cells between them. */
export async function callingTool(tx: Tx, id: ConversationId, taskId: TaskId) {
	let task = await tx.task(taskId);
	let nested = false;
	while (
		task?.kind === ToolTask.definition.name &&
		task.conversationId === id
	) {
		const input = task.input as ToolTaskInput;
		if (input.kind === "model") {
			const message = (await tx.entry(input.assistant))?.model?.[0];
			const call =
				message?.role === "assistant"
					? message.content.find(
							(part) => part.type === "toolCall" && part.id === input.callId,
						)
					: undefined;
			return {
				round: input.assistant,
				nested,
				task: task.id,
				name: call?.type === "toolCall" ? call.name : undefined,
			};
		}
		nested = true;
		task = await tx.task(input.parent);
	}
}
