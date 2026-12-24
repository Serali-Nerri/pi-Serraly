import { minuteTimestamp } from "@howaboua/agent-comms-core/response";
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import {
	DatabaseSync,
	type SQLInputValue,
	type SQLOutputValue,
	type StatementSync,
} from "node:sqlite";
import { caseFold } from "unicode-case-folding";
import type {
	BoardDetail,
	BoardIndex,
	BoardSummary,
	DiscussionSummary,
	Post,
	ThreadDetail,
	ThreadPage,
	ThreadStatus,
	ViewSource,
} from "./contracts.ts";

type Row = Record<string, SQLOutputValue>;
const MAX_CACHED_STATEMENTS = 64;

function text(row: Row, key: string): string {
	const value = row[key];
	if (typeof value !== "string")
		throw new Error(`Invalid board archive field: ${key}`);
	return value;
}
function count(row: Row, key: string): number {
	const value = row[key];
	if (typeof value !== "number" || !Number.isSafeInteger(value))
		throw new Error(`Invalid board archive count: ${key}`);
	return value;
}
function timestamp(row: Row, key: string): string {
	return minuteTimestamp(text(row, key));
}
function nullableTimestamp(row: Row, key: string): string | null {
	return row[key] === null ? null : timestamp(row, key);
}
function post(row: Row): Post {
	return {
		id: text(row, "id"),
		channel: text(row, "channel"),
		author: text(row, "author"),
		createdAt: timestamp(row, "created_at"),
		text: text(row, "text"),
	};
}

/** The archive is opened read-only; no migrations, board creation or subscriptions. */
export class Archive {
	private db: DatabaseSync | undefined;
	private readonly source: ViewSource;
	private readonly instanceId: string;
	private readonly stmtCache = new Map<string, StatementSync>();
	private hasThreadStatuses = false;
	private hasThreadSummaries = false;
	private schemaVersion = 0;

	constructor(source: ViewSource) {
		this.source = source;
		this.instanceId = randomBytes(6).toString("hex");
		this.tryOpen();
	}

	private tryOpen(): void {
		if (this.db) return;
		try {
			statSync(this.source.databasePath);
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT")
				return;
			throw error;
		}
		const db = new DatabaseSync(this.source.databasePath, { readOnly: true });
		try {
			db.exec("PRAGMA busy_timeout=2000; PRAGMA query_only=ON");
			if (db.prepare("PRAGMA user_version").get()?.["user_version"] !== 1)
				throw new Error("Unsupported board archive version");
			this.db = db;
			this.inspectTables();
			this.schemaVersion = Number(
				db.prepare("PRAGMA schema_version").get()?.["schema_version"] ?? 0,
			);
		} catch (error) {
			db.close();
			throw error;
		}
	}

	private inspectTables(): void {
		const tables = new Set(
			this.all(
				"SELECT name FROM sqlite_master WHERE type='table' AND name IN ('thread_statuses','thread_summaries')",
			).map((row) => text(row, "name")),
		);
		this.hasThreadStatuses = tables.has("thread_statuses");
		this.hasThreadSummaries = tables.has("thread_summaries");
	}

	private syncSchema(): void {
		if (!this.db) return;
		const current = Number(
			this.prepare("PRAGMA schema_version")?.get()?.["schema_version"] ?? 0,
		);
		if (current === this.schemaVersion) return;
		this.schemaVersion = current;
		if (!this.hasThreadStatuses || !this.hasThreadSummaries)
			this.inspectTables();
	}

	private readTx<T>(fn: () => T): T {
		if (!this.db && existsSync(this.source.databasePath)) this.tryOpen();
		if (!this.db || this.db.isTransaction) return fn();
		this.db.exec("BEGIN");
		try {
			this.syncSchema();
			const result = fn();
			this.db.exec("COMMIT");
			return result;
		} catch (error) {
			if (this.db.isTransaction) {
				try {
					this.db.exec("ROLLBACK");
				} catch {
					// Ignore rollback failure.
				}
			}
			throw error;
		}
	}

	versionToken(): string {
		if (!this.db && existsSync(this.source.databasePath)) this.tryOpen();
		if (!this.db) return `${this.instanceId}-empty`;
		const dataVersion = Number(
			this.prepare("PRAGMA data_version")?.get()?.["data_version"] ?? 0,
		);
		const schemaVersion = Number(
			this.prepare("PRAGMA schema_version")?.get()?.["schema_version"] ?? 0,
		);
		return `${this.instanceId}-${dataVersion}-${schemaVersion}`;
	}

	close(): void {
		this.stmtCache.clear();
		this.db?.close();
		this.db = undefined;
	}

	private prepare(sql: string): StatementSync | undefined {
		if (!this.db) return undefined;
		let stmt = this.stmtCache.get(sql);
		if (!stmt) {
			if (this.stmtCache.size >= MAX_CACHED_STATEMENTS) this.stmtCache.clear();
			stmt = this.db.prepare(sql);
			this.stmtCache.set(sql, stmt);
		}
		return stmt;
	}

	private all(sql: string, ...args: SQLInputValue[]): Row[] {
		return this.prepare(sql)?.all(...args) ?? [];
	}

	private status(id: string, threadId: string): ThreadStatus {
		if (!this.hasThreadStatuses) return "open";
		const value = this.all(
			"SELECT status FROM thread_statuses WHERE board_id=? AND thread_id=?",
			id,
			threadId,
		)[0]?.["status"];
		return value === "completed" || value === "abandoned" ? value : "open";
	}

	private summary(id: string, threadId: string): DiscussionSummary | null {
		if (!this.hasThreadSummaries) return null;
		const row = this.all(
			`SELECT s.*, EXISTS(SELECT 1 FROM posts p WHERE p.board_id=s.board_id AND p.root=s.thread_id
			AND p.seq>(SELECT seq FROM posts covered WHERE covered.board_id=s.board_id AND covered.id=s.through_message_id)) AS has_newer_posts
			FROM thread_summaries s WHERE s.board_id=? AND s.thread_id=?`,
			id,
			threadId,
		)[0];
		return row
			? {
					text: text(row, "text"),
					createdAt: timestamp(row, "created_at"),
					throughMessageId: text(row, "through_message_id"),
					hasNewerPosts: count(row, "has_newer_posts") === 1,
					provider: text(row, "provider"),
					model: text(row, "model"),
					reasoning: text(row, "reasoning"),
				}
			: null;
	}

	private mapBoardRow(row: Row): BoardSummary {
		return {
			id: text(row, "board_id"),
			rootSessionId: text(row, "root_session_id"),
			createdAt: timestamp(row, "created_at"),
			lastActivity: nullableTimestamp(row, "last_activity"),
			channels: count(row, "channels"),
			posts: count(row, "posts"),
			agents: count(row, "agents"),
		};
	}

	private syntheticCurrentBoard(): BoardSummary {
		return {
			id: this.source.boardId,
			rootSessionId: this.source.sessionId,
			createdAt: null,
			lastActivity: null,
			channels: 0,
			posts: 0,
			agents: 0,
		};
	}

	index(): BoardIndex {
		return this.readTx(() => {
			const { databasePath: _path, ...context } = this.source;
			const boards: BoardSummary[] = this.all(
				`SELECT b.board_id,b.root_session_id,b.created_at,
				(SELECT created_at FROM posts WHERE board_id=b.board_id ORDER BY seq DESC LIMIT 1) AS last_activity,
				(SELECT COUNT(*) FROM channels WHERE board_id=b.board_id) AS channels,
				(SELECT COUNT(*) FROM posts WHERE board_id=b.board_id) AS posts,
				(SELECT COUNT(DISTINCT author) FROM posts WHERE board_id=b.board_id) AS agents
				FROM boards b WHERE owner_folder=? ORDER BY substr(COALESCE(last_activity,b.created_at),1,16) DESC,(SELECT MAX(seq) FROM posts WHERE board_id=b.board_id) DESC,b.board_id DESC`,
				this.source.folder,
			).map((row) => this.mapBoardRow(row));
			if (!boards.some((board) => board.id === context.boardId))
				boards.unshift(this.syntheticCurrentBoard());
			return { context, boards };
		});
	}

	private board(id: string): BoardSummary {
		const row = this.all(
			`SELECT b.board_id,b.root_session_id,b.created_at,
			(SELECT created_at FROM posts WHERE board_id=b.board_id ORDER BY seq DESC LIMIT 1) AS last_activity,
			(SELECT COUNT(*) FROM channels WHERE board_id=b.board_id) AS channels,
			(SELECT COUNT(*) FROM posts WHERE board_id=b.board_id) AS posts,
			(SELECT COUNT(DISTINCT author) FROM posts WHERE board_id=b.board_id) AS agents
			FROM boards b WHERE owner_folder=? AND board_id=?`,
			this.source.folder,
			id,
		)[0];
		if (row) return this.mapBoardRow(row);
		if (id === this.source.boardId) return this.syntheticCurrentBoard();
		throw new Error("Board not found in this folder");
	}

	private requireBoard(id: string): void {
		if (id === this.source.boardId) return;
		const exists = this.prepare(
			"SELECT 1 FROM boards WHERE owner_folder=? AND board_id=?",
		)?.get(this.source.folder, id);
		if (!exists) throw new Error("Board not found in this folder");
	}

	detail(id: string): BoardDetail {
		return this.readTx(() => {
			const board = this.board(id);
			const channels = this.all(
				`SELECT c.name,c.author,c.created_at,
				COALESCE(agg.posts,0) AS posts,
				COALESCE(agg.threads,0) AS threads,
				latest.created_at AS last_activity
				FROM channels c
				LEFT JOIN (
					SELECT channel,COUNT(*) AS posts,COUNT(CASE WHEN id=root THEN 1 END) AS threads,MAX(seq) AS max_seq
					FROM posts WHERE board_id=? GROUP BY channel
				) agg ON agg.channel=c.name
				LEFT JOIN posts latest ON latest.seq=agg.max_seq
				WHERE c.board_id=?
				ORDER BY substr(COALESCE(latest.created_at,c.created_at),1,16) DESC,agg.max_seq DESC,c.name`,
				id,
				id,
			).map((row) => ({
				name: text(row, "name"),
				author: text(row, "author"),
				createdAt: timestamp(row, "created_at"),
				posts: count(row, "posts"),
				threads: count(row, "threads"),
				lastActivity: nullableTimestamp(row, "last_activity"),
			}));
			const agents = this.all(
				`SELECT agg.author,agg.posts,latest.created_at AS last_activity
				FROM (
					SELECT author,COUNT(*) AS posts,MAX(seq) AS max_seq
					FROM posts WHERE board_id=? GROUP BY author
				) agg
				JOIN posts latest ON latest.seq=agg.max_seq
				ORDER BY agg.posts DESC,agg.author`,
				id,
			).map((row) => ({
				name: text(row, "author"),
				posts: count(row, "posts"),
				lastActivity: timestamp(row, "last_activity"),
			}));
			const subscriptions = this.all(
				"SELECT target,agent,enabled FROM subscriptions WHERE board_id=? ORDER BY target,agent",
				id,
			).map((row) => ({
				target: text(row, "target"),
				agent: text(row, "agent"),
				enabled: count(row, "enabled") === 1,
			}));
			return { board, channels, agents, subscriptions };
		});
	}

	threads(id: string, params: URLSearchParams): ThreadPage {
		return this.readTx(() => {
			this.requireBoard(id);
			const channel = params.get("channel");
			const query = params.get("q");
			const author = params.get("author");
			const full = params.get("full") === "true";
			const summaries = this.hasThreadSummaries && !full;
			if (query && query.length > 1000) throw new Error("Search is too long");
			const where = ["r.board_id=?", "r.id=r.root"];
			const args: SQLInputValue[] = [id];
			if (channel !== null) {
				where.push("r.channel=?");
				args.push(channel);
			}
			if (query || author) {
				const match = ["m.board_id=r.board_id", "m.root=r.id"];
				if (query) {
					match.push("instr(m.body_search,?)>0");
					args.push(caseFold(query));
				}
				if (author) {
					match.push("m.author=?");
					args.push(author);
				}
				const originals = `EXISTS(SELECT 1 FROM posts m WHERE ${match.join(" AND ")})`;
				if (summaries) {
					const summaryMatch = ["s.board_id=r.board_id", "s.thread_id=r.id"];
					if (query) {
						summaryMatch.push("instr(s.body_search,?)>0");
						args.push(caseFold(query));
					}
					if (author) {
						summaryMatch.push(
							"EXISTS(SELECT 1 FROM posts a WHERE a.board_id=r.board_id AND a.root=r.id AND a.author=?)",
						);
						args.push(author);
					}
					where.push(
						`((NOT EXISTS(SELECT 1 FROM thread_summaries s WHERE s.board_id=r.board_id AND s.thread_id=r.id) AND ${originals}) OR EXISTS(SELECT 1 FROM thread_summaries s WHERE ${summaryMatch.join(" AND ")}))`,
					);
				} else where.push(originals);
			}
			const cursor = this.cursor(params);
			const rows = this.db
				? this.db
						.prepare(
							`SELECT t.id,t.channel,t.author,t.text,t.created_at,latest.created_at AS last_activity,t.last_seq,t.replies
							FROM (
								SELECT r.id,r.channel,r.author,r.text,r.created_at,
								MAX(p.seq) AS last_seq,COUNT(*)-1 AS replies
								FROM posts r JOIN posts p ON p.board_id=r.board_id AND p.root=r.id
								WHERE ${where.join(" AND ")} GROUP BY r.id HAVING MAX(p.seq)<? ORDER BY last_seq DESC LIMIT 41
							) t
							JOIN posts latest ON latest.seq=t.last_seq
							ORDER BY t.last_seq DESC`,
						)
						.all(...args, cursor ?? Number.MAX_SAFE_INTEGER)
				: [];
			const visible = rows.slice(0, 40);
			const last = visible.at(-1);
			const threadIds = visible.map((row) => text(row, "id"));
			const placeholders = threadIds.map(() => "?").join(",");
			const statusMap = new Map<string, ThreadStatus>();
			if (this.db && this.hasThreadStatuses && threadIds.length > 0) {
				const statusRows = this.db
					.prepare(
						`SELECT thread_id,status FROM thread_statuses WHERE board_id=? AND thread_id IN (${placeholders})`,
					)
					.all(id, ...threadIds);
				for (const row of statusRows) {
					const val = row["status"];
					if (val === "completed" || val === "abandoned")
						statusMap.set(text(row, "thread_id"), val);
				}
			}
			const summaryTextMap = new Map<string, string>();
			if (this.db && this.hasThreadSummaries && threadIds.length > 0) {
				const summaryRows = this.db
					.prepare(
						`SELECT thread_id,text FROM thread_summaries WHERE board_id=? AND thread_id IN (${placeholders})`,
					)
					.all(id, ...threadIds);
				for (const row of summaryRows)
					summaryTextMap.set(text(row, "thread_id"), text(row, "text"));
			}
			return {
				threads: visible.map((row) => {
					const threadId = text(row, "id");
					const summaryText = summaryTextMap.get(threadId);
					return {
						status: statusMap.get(threadId) ?? "open",
						summarized: summaryText !== undefined,
						id: threadId,
						channel: text(row, "channel"),
						author: text(row, "author"),
						preview: (full
							? text(row, "text")
							: (summaryText ?? text(row, "text"))
						).slice(0, 600),
						createdAt: timestamp(row, "created_at"),
						lastActivity: timestamp(row, "last_activity"),
						replies: count(row, "replies"),
					};
				}),
				nextCursor:
					rows.length > 40 && last ? String(count(last, "last_seq")) : null,
			};
		});
	}

	thread(id: string, threadId: string, params: URLSearchParams): ThreadDetail {
		return this.readTx(() => {
			this.requireBoard(id);
			const root = this.all(
				"SELECT id,channel,author,created_at,text FROM posts WHERE board_id=? AND id=? AND root=id",
				id,
				threadId,
			)[0];
			if (!root) throw new Error("Thread not found in this board");
			const summary = this.summary(id, threadId);
			const status = this.status(id, threadId);
			if (summary && params.get("full") !== "true")
				return { status, summary, root: null, replies: [], nextCursor: null };
			const rows = this.all(
				"SELECT seq,id,channel,author,created_at,text FROM posts WHERE board_id=? AND root=? AND id<>root AND seq>? ORDER BY seq LIMIT 81",
				id,
				threadId,
				this.cursor(params) ?? 0,
			);
			const visible = rows.slice(0, 80);
			const last = visible.at(-1);
			return {
				status,
				summary,
				root: post(root),
				replies: visible.map(post),
				nextCursor:
					rows.length > 80 && last ? String(count(last, "seq")) : null,
			};
		});
	}

	private cursor(params: URLSearchParams): number | undefined {
		const value = params.get("cursor");
		if (value === null) return undefined;
		if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(Number(value)))
			throw new Error("Invalid page cursor");
		return Number(value);
	}
}
