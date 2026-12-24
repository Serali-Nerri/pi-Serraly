import type { Context } from "@earendil-works/pi-roam/v1";
import type {
	Conversation,
	ConversationId,
	EntryId,
	Message,
} from "@earendil-works/pi-roam/v1/worker";
import type { Runtime } from "psychoscript";
import { BindingStatusEntry } from "../contract.ts";
import type { ShellSessions } from "../shell/sessions.ts";

type Admission = {
	id: EntryId;
	head: EntryId | undefined;
	hadShells: boolean;
	message: Message;
};

function codeInventory(bindings: readonly Runtime.SessionBinding[]) {
	const shown: string[] = [];
	let length = 0;
	let omitted = 0;
	for (const binding of bindings) {
		if (binding.name === "globalThis") continue;
		const name = binding.loaded ? binding.name : binding.name + " (disk)";
		if (length + name.length + 2 > 8000) {
			omitted++;
			continue;
		}
		shown.push(name);
		length += name.length + 2;
	}
	const names = shown.length
		? shown.join(", ")
		: omitted
			? "none shown"
			: "none";
	return "Bindings: " + names + (omitted ? " (" + omitted + " omitted)" : "");
}

export function bindingStatus(
	code: (id: ConversationId) => readonly Runtime.SessionBinding[],
	shells: (id: ConversationId) => ShellSessions | undefined,
) {
	const admissions = new Map<ConversationId, Admission>();
	function sample(id: ConversationId) {
		try {
			return { title: "Bindings", content: codeInventory(code(id)) };
		} catch (error) {
			return {
				title: "Bindings unavailable",
				content:
					"Bindings could not be inspected: " +
					(error instanceof Error ? error.message : String(error)),
			};
		}
	}
	return {
		clear: () => admissions.clear(),
		forget: (id: ConversationId) => admissions.delete(id),
		async admit(conv: Conversation, context: Context, now: number) {
			context.abortSignal?.throwIfAborted();
			const previous = admissions.get(conv.id);
			const marker = await conv.commit(
				(tx) => tx.latestHeadMarker(conv.id),
				context,
			);
			const retained = !!previous && (!marker || previous.id >= marker.head);
			if (retained && previous.head === marker?.id) return previous.message;
			const inventory = await shells(conv.id)?.inventory(conv.id, context);
			const { title, content: bindings } = sample(conv.id);
			const content = inventory ? bindings + "\n" + inventory : bindings;
			context.abortSignal?.throwIfAborted();
			const message = { role: "system" as const, content, timestamp: now };
			const entry = await conv.commit(
				(tx) =>
					tx.appendEntry(BindingStatusEntry, conv.id, {
						// Only commands are news to people. The rest is for the agent.
						data: { title: inventory ? "Commands still running" : title },
						model: [message],
					}),
				context,
			);
			admissions.set(conv.id, {
				id: entry.id,
				head: marker?.id,
				hadShells: !!inventory,
				message,
			});
			return message;
		},
	};
}
