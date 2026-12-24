import {
	INSTRUCTIONS,
	RETIRE,
	RENEW_AFTER_MS,
	utcMinute,
	persistentDeadline,
} from "../persistent/mode.ts";
import { type Context } from "@earendil-works/pi-roam/v1";
import {
	type EntryId,
	type Harness,
	type HookApi,
	type Message,
	defineDoc,
	LiveDoc,
} from "@earendil-works/pi-roam/v1/worker";
import type { PersistentContract } from "./contract.ts";

export function persistentDoc(kind: string) {
	return defineDoc<{
		enabled: boolean;
		first?: EntryId;
		started?: number;
	}>({
		kind,
		version: 1,
		scope: "session",
		initial: () => ({ enabled: false }),
		checkpointWhen: () => true,
	});
}
export async function persistentMessages(
	Doc: ReturnType<typeof persistentDoc>,
	Reminder: PersistentContract["Reminder"],
	durable: Harness,
	api: HookApi,
	ctx: Context,
	messages: readonly Message[],
	supported: boolean,
) {
	const now = api.now();
	const last = messages.findLast(
		(m) =>
			m.role === "system" &&
			typeof m.content === "string" &&
			m.content.startsWith("<persistent_mode>"),
	);
	const wasActive = !!last && last.content !== RETIRE;
	const pieces: string[] = [];
	const addition = await durable.commit(async (tx) => {
		const state = await tx.doc(Doc);
		if (!state.enabled || !supported) {
			if (!wasActive) return;
			pieces.push(RETIRE);
		} else {
			const first = (await tx.doc(LiveDoc, api.conversationId)).run?.first;
			if (
				state.started === undefined ||
				now - state.started >= RENEW_AFTER_MS ||
				(first && first !== state.first)
			) {
				state.started = now;
				if (first) state.first = first;
			}
			if (!wasActive) pieces.push(INSTRUCTIONS);
			const deadline = persistentDeadline(state.started);
			const clock = "Current UTC time: " + utcMinute(now) + ".";
			const latest = (prefix: string) => {
				const found = messages.findLast(
					(m) =>
						m.role === "system" &&
						typeof m.content === "string" &&
						m.content.includes(prefix),
				);
				return typeof found?.content === "string" ? found.content : "";
			};
			if (
				!wasActive ||
				!latest("Persistent working deadline:").includes(deadline)
			)
				pieces.push(deadline);
			if (!latest("Current UTC time:").includes(clock)) pieces.push(clock);
		}
		if (!pieces.length) return;
		const message = {
			role: "system" as const,
			content: pieces.join("\n\n"),
			timestamp: now,
		};
		await tx.appendEntry(Reminder, api.conversationId, {
			data: { time: now },
			model: [message],
		});
		return message;
	}, ctx);
	if (addition) return { messages: [...messages, addition] };
}
