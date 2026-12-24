import { INPUT_ENTRY, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	type Cursor,
	type EntryId,
	type Message,
	SystemEntry,
	type Tx,
	UserEntry,
} from "@earendil-works/pi-roam/v1/worker";
import type { RolloverTailMode } from "../contract.ts";
import {
	AdvisoryEntry,
	CheckpointRequestEntry,
	CompactionTailEntry,
	WindowEntry,
} from "../notices.ts";

type Entry = Awaited<ReturnType<Tx["scanEntries"]>>["items"][number];

async function entriesFrom(tx: Tx, id: ConversationId, first: EntryId) {
	const entries: Entry[] = [];
	let cursor: Cursor | undefined;
	do {
		const page = await tx.scanEntries(
			{ conversationId: id, order: "ascending", minEntryId: first },
			64,
			cursor,
		);
		entries.push(...page.items);
		cursor = page.next;
	} while (cursor !== undefined);
	return entries;
}

/** Asks for something new. Reports, replies and plugin notices join the work underway. */
function isRequest(entry: Entry) {
	const author = inputAuthor(entry);
	if (!author)
		return entry.kind === INPUT_ENTRY || entry.kind === UserEntry.kind;
	return (
		author.kind === "person" ||
		author.kind === "agent" ||
		(author.kind === "conversation" && author.main === true)
	);
}

/** The new window brings its own identity, and a reminder is not conversation. */
const outgoing = new Set<string>([
	WindowEntry.kind,
	AdvisoryEntry.kind,
	CheckpointRequestEntry.kind,
]);

function carried(entry: Entry, mode: "conversation" | "full"): Message[] {
	if (outgoing.has(entry.kind)) return [];
	return (entry.model ?? []).flatMap((message): Message[] => {
		// A notice here would take the place of the next system prompt.
		if (message.role === "system") return [];
		if (message.role === "assistant") {
			if (message.stopReason === "error" || message.stopReason === "aborted")
				return [];
			if (mode === "full") return [message];
			const content = message.content.filter((part) => part.type === "text");
			return content.length
				? [{ ...message, content, stopReason: "stop" }]
				: [];
		}
		if (mode === "full") return [message];
		return message.role === "user" && isRequest(entry) ? [message] : [];
	});
}

/** The conversation since the save in `round`, once the run that saved has answered. */
export async function savedTail(
	tx: Tx,
	id: ConversationId,
	round: EntryId,
	mode: Exclude<RolloverTailMode, "off">,
) {
	const entries = await entriesFrom(tx, id, round);
	const end = entries.findIndex(isRequest);
	const answered = entries.slice(0, end < 0 ? undefined : end).some((entry) => {
		const message = entry.model?.[0];
		return (
			message?.role === "assistant" &&
			message.stopReason === "stop" &&
			!message.content.some((part) => part.type === "toolCall")
		);
	});
	return answered
		? entries.flatMap((entry) => carried(entry, mode))
		: undefined;
}

/**
 * Durable has already chosen to keep everything from `firstKept`. Put the tail in
 * its place. Edits change only what the model reads, never the transcript.
 */
export async function keepOnlyTail(
	tx: Tx,
	id: ConversationId,
	firstKept: EntryId,
	tail: Message[],
) {
	const kept = (await entriesFrom(tx, id, firstKept)).filter(
		(entry) => entry.model?.length && entry.kind !== SystemEntry.kind,
	);
	const [first, ...rest] = kept;
	if (!first) return;
	await tx.appendEntry(CompactionTailEntry, id, {
		edits: [
			tail.length
				? { target: first.id, action: "replace", messages: tail }
				: { target: first.id, action: "omit" },
			...rest.map(({ id: target }) => ({ target, action: "omit" as const })),
		],
	});
}
