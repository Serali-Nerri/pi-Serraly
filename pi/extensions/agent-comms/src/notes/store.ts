import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { type Database, openDatabase, type Statement } from "./sqlite.mjs";

export const HISTORY_WINDOWS = [0, 5, 10, 25] as const;
export const CONVERSATION_DAYS = [0, 7, 30] as const;
export interface SessionPruningPolicy {
	windows: (typeof HISTORY_WINDOWS)[number];
	days: (typeof CONVERSATION_DAYS)[number];
}
const PRUNING_OFF: SessionPruningPolicy = { windows: 0, days: 0 };
export const RESTART_NOTICE =
	"Memory savings take effect after restarting Pi. /reload is not sufficient.";
function pruningPolicy(value: unknown): SessionPruningPolicy {
	if (!value || typeof value !== "object")
		throw new Error("Invalid pruning policy");
	const policy = value as SessionPruningPolicy;
	if (
		!HISTORY_WINDOWS.includes(policy.windows) ||
		!CONVERSATION_DAYS.includes(policy.days)
	)
		throw new Error("Invalid pruning policy");
	return { windows: policy.windows, days: policy.days };
}

export interface SessionRef {
	id: string;
	file: string | undefined;
}
export interface NoteRevision {
	id: string;
	path: string;
	text: string;
	mode: "replace" | "append" | "delete";
	createdAt: number;
	updatedAt: number;
}

interface PreparedStatements {
	upsertSession: Statement<[string, string | null, number], unknown>;
	getPruningPolicy: Statement<[string], unknown>;
	setPruningPolicy: Statement<[string, number, number], unknown>;
	insertNote: Statement<
		[string, string, string, string, string, number, number],
		unknown
	>;
	readNote: Statement<[string], NoteRevision>;
	updateFile: Statement<[string, string], unknown>;
	sessionFile: Statement<[string], { file_path: string | null }>;
	countSessions: Statement<[], { n: number }>;
	countNotes: Statement<[], { n: number }>;
	listSessionFiles: Statement<[], { id: string; file_path: string | null }>;
	deleteSession: Statement<[string], unknown>;
}

/** One connection per extension process. Read-only access never creates a database or session. */
export class NotesStore {
	private db: Database | undefined;
	private stmts: PreparedStatements | undefined;
	readonly path: string;
	constructor(path: string) {
		this.path = path;
	}
	private open(
		write = false,
	): { db: Database; stmts: PreparedStatements } | undefined {
		if (this.db && this.stmts) return { db: this.db, stmts: this.stmts };
		if (!write && !existsSync(this.path)) return undefined;
		if (write) mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
		const db = openDatabase(this.path);
		try {
			db.exec("PRAGMA busy_timeout = 5000");
			db.exec("PRAGMA journal_mode = WAL");
			db.exec("PRAGMA foreign_keys = ON");
			const version = db
				.prepare<[], { user_version: number }>("PRAGMA user_version")
				.get()?.user_version;
			if (version !== 0 && version !== 1) {
				throw new Error("Notes database version is not supported");
			}
			db.exec(`
			CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, file_path TEXT, updated_at INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS session_pruning (session_id TEXT PRIMARY KEY, windows INTEGER NOT NULL, days INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS notes (
				id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
				path TEXT NOT NULL, text TEXT NOT NULL, mode TEXT NOT NULL,
				created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS notes_session ON notes(session_id);
			PRAGMA user_version = 1;
		`);
			const stmts: PreparedStatements = {
				upsertSession: db.prepare(
					"INSERT INTO sessions VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET file_path = COALESCE(excluded.file_path, sessions.file_path), updated_at = excluded.updated_at",
				),
				getPruningPolicy: db.prepare(
					"SELECT windows, days FROM session_pruning WHERE session_id = ?",
				),
				setPruningPolicy: db.prepare(
					"INSERT INTO session_pruning VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET windows = excluded.windows, days = excluded.days",
				),
				insertNote: db.prepare(
					"INSERT INTO notes VALUES (?, ?, ?, ?, ?, ?, ?)",
				),
				readNote: db.prepare<[string], NoteRevision>(
					"SELECT id, path, text, mode, created_at AS createdAt, updated_at AS updatedAt FROM notes WHERE id = ?",
				),
				updateFile: db.prepare(
					"UPDATE sessions SET file_path = ? WHERE id = ?",
				),
				sessionFile: db.prepare<[string], { file_path: string | null }>(
					"SELECT file_path FROM sessions WHERE id = ?",
				),
				countSessions: db.prepare<[], { n: number }>(
					"SELECT count(*) AS n FROM sessions",
				),
				countNotes: db.prepare<[], { n: number }>(
					"SELECT count(*) AS n FROM notes",
				),
				listSessionFiles: db.prepare<
					[],
					{ id: string; file_path: string | null }
				>("SELECT id, file_path FROM sessions"),
				deleteSession: db.prepare("DELETE FROM sessions WHERE id = ?"),
			};
			this.db = db;
			this.stmts = stmts;
			return { db, stmts };
		} catch {
			db.close();
			throw new Error(
				"Local notes storage is unavailable. History remains available. Retry when local storage is restored.",
			);
		}
	}
	pruningPolicy(sessionId: string): SessionPruningPolicy {
		const row = this.open()?.stmts.getPruningPolicy.get(sessionId);
		return row ? pruningPolicy(row) : { ...PRUNING_OFF };
	}
	setPruningPolicy(sessionId: string, value: SessionPruningPolicy): void {
		const policy = pruningPolicy(value);
		this.open(true)!.stmts.setPruningPolicy.run(
			sessionId,
			policy.windows,
			policy.days,
		);
	}
	/** Persist only after a real mutation. Snapshot revisions remain immutable for branch navigation. */
	write(session: SessionRef, note: Omit<NoteRevision, "id">): NoteRevision {
		const { db, stmts } = this.open(true)!;
		const revision = { ...note, id: randomUUID() };
		db.transaction(() => {
			stmts.upsertSession.run(session.id, session.file ?? null, Date.now());
			stmts.insertNote.run(
				revision.id,
				session.id,
				revision.path,
				revision.text,
				revision.mode,
				revision.createdAt,
				revision.updatedAt,
			);
		})();
		return revision;
	}
	read(id: string): NoteRevision | undefined {
		const row = this.open()?.stmts.readNote.get(id);
		return row ?? undefined;
	}
	updateFile(session: SessionRef): void {
		if (!session.file) return;
		this.open()?.stmts.updateFile.run(session.file, session.id);
	}
	/** Exact native thread lookup only. The JSONL header and binding remain authoritative. */
	sessionFile(threadId: string): string | undefined {
		return this.open()?.stmts.sessionFile.get(threadId)?.file_path ?? undefined;
	}
	status(): { sessions: number; revisions: number } {
		const handle = this.open();
		if (!handle) return { sessions: 0, revisions: 0 };
		return {
			sessions: handle.stmts.countSessions.get()?.n ?? 0,
			revisions: handle.stmts.countNotes.get()?.n ?? 0,
		};
	}
	sessionFiles(): Record<string, string | null> {
		const rows = this.open()?.stmts.listSessionFiles.all() ?? [];
		return Object.fromEntries(rows.map((row) => [row.id, row.file_path]));
	}
	prune(activeSessionId: string): {
		removed: number;
		unknownPaths: number;
		inaccessible: number;
	} {
		const handle = this.open();
		const result = { removed: 0, unknownPaths: 0, inaccessible: 0 };
		if (!handle) return result;
		const sessions = handle.stmts.listSessionFiles.all();
		for (const session of sessions) {
			if (session.id === activeSessionId) continue;
			if (!session.file_path) {
				result.unknownPaths++;
				continue;
			}
			try {
				statSync(session.file_path);
			} catch (error) {
				// Only missing paths prove deletion. Permission failures and malformed paths do not.
				if ((error as NodeJS.ErrnoException).code === "ENOENT") {
					handle.stmts.deleteSession.run(session.id);
					result.removed++;
				} else result.inaccessible++;
			}
		}
		return result;
	}
	close(): void {
		this.db?.close();
		this.db = undefined;
		this.stmts = undefined;
	}
}
