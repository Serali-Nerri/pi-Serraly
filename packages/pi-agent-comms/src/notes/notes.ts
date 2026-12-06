import type {
	ExtensionAPI,
	ExtensionContext,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { minuteTimestamp } from "../timestamps.js";
import { isContextAgentName } from "./agent-identity.js";
import type { NoteSnapshotData } from "./bridge.js";
import { canonicalPath } from "./note-query.js";
import { type NoteRevision, NotesStore, type SessionRef } from "./store.js";

export { normalizeNoteParams, readNotes } from "./note-query.js";

export const NOTE_RECEIPT = "notes-compaction:note:v1";
export interface NoteReceipt {
	protocol: 1;
	sessionId: string;
	windowId: string;
	runId: string;
	origin?: "routed";
	/** Model-invisible recovery snapshot follows native fork and branch projections. */
	revision: NoteRevision;
}

export function sessionRef(ctx: ExtensionContext): SessionRef {
	return {
		id: ctx.sessionManager.getSessionId(),
		file: ctx.sessionManager.getSessionFile(),
	};
}

export function noteReceipt(data: unknown): NoteReceipt | undefined {
	if (
		!data ||
		typeof data !== "object" ||
		!("protocol" in data) ||
		data.protocol !== 1 ||
		!("revision" in data)
	)
		return;
	const record = data as Partial<NoteReceipt>;
	const revision = record.revision;
	if (
		typeof record.sessionId !== "string" ||
		typeof record.windowId !== "string" ||
		typeof record.runId !== "string" ||
		(record.origin !== undefined && record.origin !== "routed") ||
		!revision ||
		typeof revision.id !== "string" ||
		typeof revision.path !== "string" ||
		typeof revision.text !== "string" ||
		!["replace", "append", "delete"].includes(revision.mode) ||
		!Number.isFinite(revision.createdAt) ||
		!Number.isFinite(revision.updatedAt)
	)
		return;
	return record as NoteReceipt;
}

function relativeLegacyPath(path: string): string {
	const components = path.split("/");
	const boundary = components.indexOf("notes");
	return components[0] === "" &&
		isContextAgentName(components.slice(0, boundary).join("/")) &&
		boundary > 1
		? components.slice(boundary + 1).join("/")
		: path;
}

function snapshotNotes(data: unknown, id: string): NoteRevision[] | undefined {
	if (
		!data ||
		typeof data !== "object" ||
		!("protocol" in data) ||
		data.protocol !== 1 ||
		!("files" in data) ||
		!Array.isArray(data.files)
	)
		return;
	const notes: NoteRevision[] = [];
	for (const file of data.files) {
		if (
			!file ||
			typeof file !== "object" ||
			typeof file.path !== "string" ||
			typeof file.text !== "string"
		)
			continue;
		notes.push({
			id,
			path: relativeLegacyPath(file.path),
			text: file.text,
			mode: file.operation === "local_append_overlay" ? "append" : "replace",
			createdAt: typeof file.createdAt === "number" ? file.createdAt : 0,
			updatedAt: typeof file.updatedAt === "number" ? file.updatedAt : 0,
		});
	}
	return notes;
}

/** Only selected-branch receipts choose visible revisions. Sibling writes never leak. */
export function collectNotes(
	store: Pick<NotesStore, "read">,
	entries: readonly SessionEntry[],
): Map<string, NoteRevision> {
	const selected = new Map<
		string,
		{
			revision: NoteRevision;
			receipt?: boolean;
			edits?: {
				id: string;
				action: "write" | "append";
				text: string;
				time: number;
			}[];
		}
	>();
	for (const entry of entries) {
		if (
			entry.type === "branch_summary" &&
			entry.details &&
			typeof entry.details === "object" &&
			"codexContextNoteHandoff" in entry.details
		) {
			for (const note of snapshotNotes(
				entry.details.codexContextNoteHandoff,
				entry.id,
			) ?? [])
				selected.set(note.path, { revision: note });
			continue;
		}
		if (entry.type !== "custom") continue;
		if (entry.customType === NOTE_RECEIPT) {
			const receipt = noteReceipt(entry.data);
			if (!receipt)
				throw new Error(
					"A saved note could not be read. Open an intact session branch to recover it.",
				);
			if (receipt.revision.mode === "delete")
				selected.delete(receipt.revision.path);
			else
				selected.set(receipt.revision.path, {
					revision: receipt.revision,
					receipt: true,
				});
		} else if (entry.customType === "codex-context-note") {
			const data = entry.data as
				| {
						protocol?: unknown;
						path?: unknown;
						text?: unknown;
						action?: unknown;
						timestamp?: unknown;
				  }
				| undefined;
			if (
				data?.protocol !== 1 ||
				typeof data.path !== "string" ||
				typeof data.text !== "string" ||
				(data.action !== "write" && data.action !== "append")
			)
				continue;
			const path = relativeLegacyPath(data.path);
			const previous = selected.get(path);
			const time = typeof data.timestamp === "number" ? data.timestamp : 0;
			if (previous) {
				(previous.edits ??= []).push({
					id: entry.id,
					action: data.action,
					text: data.text,
					time,
				});
			} else {
				selected.set(path, {
					revision: {
						id: entry.id,
						path,
						text: data.text,
						mode: "replace",
						createdAt: time,
						updatedAt: time,
					},
				});
			}
		} else if (entry.customType === "codex-context-note-snapshot") {
			const snapshot = snapshotNotes(entry.data, entry.id);
			if (!snapshot) continue;
			selected.clear();
			for (const note of snapshot) selected.set(note.path, { revision: note });
		}
	}
	const notes = new Map<string, NoteRevision>();
	for (const note of selected.values()) {
		// Read only surviving bases. Legacy edits still consume their database-backed
		// predecessor; forks retain the receipt fallback when that row was pruned.
		let revision = note.receipt
			? (store.read(note.revision.id) ?? note.revision)
			: note.revision;
		for (const edit of note.edits ?? [])
			revision = {
				...revision,
				id: edit.id,
				text: edit.action === "append" ? revision.text + edit.text : edit.text,
				mode: "replace",
				updatedAt: edit.time,
			};
		notes.set(revision.path, revision);
	}
	return notes;
}

/** Receipts carry recovery text, so detached reads need neither a database nor another process. */
export function exportNotesSnapshot(
	entries: readonly SessionEntry[],
	agentName: string,
): NoteSnapshotData {
	if (!isContextAgentName(agentName))
		throw new Error("Invalid notes agent identity");
	const notes = collectNotes({ read: () => undefined }, entries);
	const snapshot: NoteSnapshotData = {
		protocol: 1,
		timestamp: Date.now(),
		files: [...notes.values()]
			.sort((a, b) => a.path.localeCompare(b.path))
			.map((note) => ({
				path: `${agentName}/notes/${canonicalPath(note.path, agentName)}`,
				text: note.text,
				createdAt: note.createdAt,
				updatedAt: note.updatedAt,
				operation: "local_replacement" as const,
			})),
	};
	if (Buffer.byteLength(JSON.stringify(snapshot)) > 10_000_000)
		throw new Error(
			"Notes snapshot exceeds the retained checkpoint size limit",
		);
	return snapshot;
}

export function noteHints(
	store: NotesStore,
	ctx: ExtensionContext,
	agent: string,
): string {
	const paths = [
		...collectNotes(store, ctx.sessionManager.getBranch()).values(),
	]
		.sort((a, b) => b.updatedAt - a.updatedAt)
		.slice(0, 5)
		.map((note) => `${agent}/notes/${note.path}`);
	return paths.length
		? `Recent notes in virtual filesystem: ${paths.join(", ")}`.slice(0, 4000)
		: "";
}

export function appendNoteReceipt(
	pi: ExtensionAPI,
	store: NotesStore,
	ctx: ExtensionContext,
	root: string,
	note: Omit<NoteRevision, "id">,
	windowId: string,
	runId: string,
	routed = false,
): void {
	let revision: NoteRevision;
	try {
		revision = store.write(sessionRef(ctx), note);
	} catch {
		throw new Error(
			"Note not saved. Branch unchanged. Retry when local storage is available.",
		);
	}
	try {
		pi.appendEntry(NOTE_RECEIPT, {
			protocol: 1,
			sessionId: ctx.sessionManager.getSessionId(),
			windowId,
			runId,
			...(routed ? { origin: "routed" as const } : {}),
			revision,
		} satisfies NoteReceipt);
	} catch {
		throw new Error(
			`Stored ${root}${note.path} but did not attach it to this session. Reread before retrying.`,
		);
	}
}

function appendNoteText(previous: string | undefined, chunk: string): string {
	if (!previous) return chunk;
	return !previous.endsWith("\n") && chunk && !chunk.startsWith("\n")
		? `${previous}\n${chunk}`
		: `${previous}${chunk}`;
}

export function planNoteMutation(
	notes: ReadonlyMap<string, NoteRevision>,
	params: Record<string, unknown>,
	agent: string,
): { result: Record<string, unknown>; revision?: Omit<NoteRevision, "id"> } {
	const action = String(params["action"] ?? "");
	const root = `${agent}/notes/`;
	const path = params["path"] as string;
	const canonical = `${root}${path}`;
	const now = Date.now();
	const previous = notes.get(path);

	const append = action === "append_to_file" || action === "append";
	if (action === "write_file" || action === "write" || append) {
		const content = params["content"];
		if (typeof content !== "string")
			throw new Error(`notes ${append ? "append" : "write"} requires content`);
		const updated = append ? appendNoteText(previous?.text, content) : content;
		const bytes = Buffer.byteLength(updated, "utf8");
		return {
			result: {
				path: canonical,
				agent,
				updated_at: minuteTimestamp(now),
				bytes,
				...(!previous ? { created: true } : {}),
			},
			revision: {
				path,
				text: updated,
				mode: "replace",
				createdAt: previous?.createdAt ?? now,
				updatedAt: now,
			},
		};
	}

	if (action === "delete_file" || action === "delete") {
		return {
			result: { path: canonical, deleted: previous !== undefined },
			...(previous
				? {
						revision: {
							path,
							text: "",
							mode: "delete",
							createdAt: previous.createdAt,
							updatedAt: now,
						},
					}
				: {}),
		};
	}

	throw new Error(`Unsupported notes mutation ${action}`);
}

export function mutateLocalNote(
	pi: ExtensionAPI,
	store: NotesStore,
	params: Record<string, unknown>,
	ctx: ExtensionContext,
	agent: string,
	windowId: string,
	runId: string,
	routed = false,
): Record<string, unknown> {
	const { result, revision } = planNoteMutation(
		collectNotes(store, ctx.sessionManager.getBranch()),
		params,
		agent,
	);
	if (revision)
		appendNoteReceipt(
			pi,
			store,
			ctx,
			`${agent}/notes/`,
			revision,
			windowId,
			runId,
			routed,
		);
	return result;
}
