import assert from "node:assert/strict";
import test from "node:test";
import {
	SessionManager,
	type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
	collectNotes,
	NOTE_RECEIPT,
	type NoteReceipt,
} from "../src/notes/notes.js";
import type { NoteRevision, NotesStore } from "../src/notes/store.js";

test("Notes reads only surviving branch revisions and replays legacy edits on the chosen body", () => {
	const session = SessionManager.inMemory("/notes-fixture");
	const a1: NoteRevision = {
		id: "A1",
		path: "A",
		text: "fallback-A1",
		mode: "replace",
		createdAt: 1,
		updatedAt: 1,
	};
	const a2: NoteRevision = {
		...a1,
		id: "A2",
		text: "fallback-A2",
		updatedAt: 2,
	};
	const b1: NoteRevision = {
		...a1,
		id: "B1",
		path: "B",
		text: "fallback-B1",
		createdAt: 4,
		updatedAt: 4,
	};
	const deleteB: NoteRevision = {
		...b1,
		id: "delete-B",
		text: "",
		mode: "delete",
		updatedAt: 5,
	};
	const c1: NoteRevision = {
		...a1,
		id: "C1",
		path: "C",
		text: "fallback-C",
		createdAt: 6,
		updatedAt: 6,
	};
	const append = (revision: NoteRevision) => {
		session.appendCustomEntry(NOTE_RECEIPT, {
			protocol: 1,
			sessionId: session.getSessionId(),
			windowId: "fixture",
			runId: revision.id,
			revision,
		} satisfies NoteReceipt);
	};
	append(a1);
	append(a2);
	session.appendCustomEntry("codex-context-note", {
		protocol: 1,
		path: "A",
		action: "append",
		text: " +appended",
		timestamp: 3,
	});
	append(b1);
	append(deleteB);
	append(c1);
	const branch: SessionEntry[] = session.getBranch();

	const requestedIds: string[] = [];
	const store: Pick<NotesStore, "read"> = {
		read(id) {
			requestedIds.push(id);
			if (id === a2.id) return { ...a2, text: "db-body-A2" };
			if (id === c1.id) return undefined;
			throw new Error("Unexpected read of superseded revision " + id);
		},
	};

	const notes = collectNotes(store, branch);
	assert.equal(notes.get("A")?.text, "db-body-A2 +appended");
	assert.equal(notes.has("B"), false);
	assert.equal(notes.get("C")?.text, "fallback-C");
	assert.equal(requestedIds.length, 2);
	assert.deepEqual(new Set(requestedIds), new Set([a2.id, c1.id]));
});
