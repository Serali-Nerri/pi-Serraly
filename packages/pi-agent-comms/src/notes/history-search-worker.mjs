import { createHash } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { createHistoryPruning } from "./history-search-pruning.mjs";
import { openDatabase } from "./sqlite.mjs";

// Shipped as checked JavaScript: Node cannot strip TypeScript in node_modules.
// Pi's jiti resolver is not installed in worker threads.
/** @typedef {import("./history-search-protocol.js").SearchRequest} SearchRequest */
/** @typedef {import("./history-search-protocol.js").SearchResponse} SearchResponse */
/** @typedef {import("./history-search-protocol.js").PruneResult} PruneResult */
/** @typedef {{
 * findDoc: import("./sqlite.mjs").Statement<[string,string], {id:number; fingerprint:string}>;
 * insertDoc: import("./sqlite.mjs").Statement<[string,string,string], unknown>;
 * updateDoc: import("./sqlite.mjs").Statement<[string,number], unknown>;
 * removeDocById: import("./sqlite.mjs").Statement<[number], unknown>;
 * removeTerms: import("./sqlite.mjs").Statement<[number], unknown>;
 * addTerms: import("./sqlite.mjs").Statement<[number,string], unknown>;
 * upsertSession: import("./sqlite.mjs").Statement<[string,string|null], unknown>;
 * dataVersion: import("./sqlite.mjs").Statement<[], {data_version:number}>;
 * listSessionDocs: import("./sqlite.mjs").Statement<[string], {item_id:string; id:number}>;
 * clearScope: import("./sqlite.mjs").Statement<[], unknown>;
 * insertScopeByLookup: import("./sqlite.mjs").Statement<[number,string,string], unknown>;
 * insertScopeDirect: import("./sqlite.mjs").Statement<[number,number], unknown>;
 * insertScopeBatch: import("./sqlite.mjs").Statement<number[], unknown>;
 * searchRanked: import("./sqlite.mjs").Statement<[string,number], {position:number}>;
 * searchRecent: import("./sqlite.mjs").Statement<[string,number], {position:number}>;
 * }} PreparedStatements */

const SCOPE_BATCH_SIZE = 64;
const SCOPE_BATCH_PLACEHOLDERS = Array.from(
	{ length: SCOPE_BATCH_SIZE },
	() => "(?, ?)",
).join(", ");

/** @type {import("./sqlite.mjs").Database | undefined} */
let database;
/** @type {PreparedStatements | undefined} */
let statements;
/** @type {Map<string, string | null>} */
const recordedSessions = new Map();
/** @type {number | undefined} */
let recordedSessionsVersion;
const pruneSession = createHistoryPruning();

/** @returns {{db: import("./sqlite.mjs").Database; stmts: PreparedStatements}} */
function open() {
	if (database && statements) return { db: database, stmts: statements };
	mkdirSync(dirname(workerData.path), { recursive: true, mode: 0o700 });
	const db = openDatabase(workerData.path);
	try {
		db.exec("PRAGMA busy_timeout = 5000");
		db.exec("PRAGMA journal_mode = WAL");
		db.transaction(() => {
			/** @type {import("./sqlite.mjs").Statement<[], {user_version:number}>} */
			const versionQuery = db.prepare("PRAGMA user_version");
			const version = versionQuery.get()?.user_version;
			if (version !== 0 && version !== 1 && version !== 2 && version !== 3)
				throw new Error("Unsupported history index version");
			// Older formats indexed full transcripts without source-kind metadata.
			// They cannot be filtered safely: discard derived rows once, then
			// rebuild only the opted-in session's visible conversation text.
			if (version !== 3)
				db.exec(`
				DROP TABLE IF EXISTS history_terms;
				DROP TABLE IF EXISTS history_documents;
				DROP TABLE IF EXISTS history_sessions;
			`);
			db.exec(`
			CREATE TABLE IF NOT EXISTS history_documents (
				id INTEGER PRIMARY KEY, session_id TEXT NOT NULL,
				item_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
				UNIQUE(session_id, item_id)
			);
			CREATE VIRTUAL TABLE IF NOT EXISTS history_terms USING fts5(
				content, content='', contentless_delete=1,
				tokenize='unicode61 remove_diacritics 2'
			);
			CREATE TABLE IF NOT EXISTS history_sessions (
				session_id TEXT PRIMARY KEY, file_path TEXT
			);
			PRAGMA user_version = 3;
		`);
		}).immediate();
		db.exec(
			"CREATE TEMP TABLE search_scope (document_id INTEGER PRIMARY KEY, position INTEGER NOT NULL)",
		);
		/** @type {PreparedStatements} */
		const stmts = {
			findDoc: db.prepare(
				"SELECT id, fingerprint FROM history_documents WHERE session_id = ? AND item_id = ?",
			),
			insertDoc: db.prepare(
				"INSERT INTO history_documents(session_id, item_id, fingerprint) VALUES (?, ?, ?)",
			),
			updateDoc: db.prepare(
				"UPDATE history_documents SET fingerprint = ? WHERE id = ?",
			),
			removeDocById: db.prepare("DELETE FROM history_documents WHERE id = ?"),
			removeTerms: db.prepare("DELETE FROM history_terms WHERE rowid = ?"),
			addTerms: db.prepare(
				"INSERT INTO history_terms(rowid, content) VALUES (?, ?)",
			),
			upsertSession: db.prepare(
				"INSERT INTO history_sessions VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET file_path = coalesce(excluded.file_path, file_path)",
			),
			dataVersion: db.prepare("PRAGMA data_version"),
			listSessionDocs: db.prepare(
				"SELECT item_id, id FROM history_documents WHERE session_id = ?",
			),
			clearScope: db.prepare("DELETE FROM search_scope"),
			insertScopeByLookup: db.prepare(
				"INSERT INTO search_scope SELECT id, ? FROM history_documents WHERE session_id = ? AND item_id = ?",
			),
			insertScopeDirect: db.prepare(
				"INSERT INTO search_scope(document_id, position) VALUES (?, ?)",
			),
			insertScopeBatch: db.prepare(
				`INSERT INTO search_scope(document_id, position) VALUES ${SCOPE_BATCH_PLACEHOLDERS}`,
			),
			searchRanked: db.prepare(`
				SELECT search_scope.position FROM history_terms
				JOIN search_scope ON search_scope.document_id = history_terms.rowid
				WHERE history_terms MATCH ?
				ORDER BY rank, search_scope.position
				LIMIT ?
			`),
			searchRecent: db.prepare(`
				SELECT search_scope.position FROM history_terms
				JOIN search_scope ON search_scope.document_id = history_terms.rowid
				WHERE history_terms MATCH ?
				ORDER BY search_scope.position DESC
				LIMIT ?
			`),
		};
		database = db;
		statements = stmts;
		return { db, stmts };
	} catch (error) {
		db.close();
		throw error;
	}
}
/** @param {Extract<SearchRequest, {action:"index"}>} request */
async function index(request) {
	if (!database && !request.items.length && !existsSync(workerData.path))
		return null;
	const { db, stmts } = open();
	const { excluded, modified: pruned } = await pruneSession(
		db,
		request.sessionId,
		request.file,
	);
	if (pruned) searchScope = undefined;
	const dataVersion = stmts.dataVersion.get()?.data_version;
	if (dataVersion !== undefined && dataVersion !== recordedSessionsVersion) {
		recordedSessions.clear();
		recordedSessionsVersion = dataVersion;
	}
	const recordedFile = recordedSessions.get(request.sessionId);
	const nextFile = request.file ?? null;
	const needsSessionWrite =
		recordedFile === undefined ||
		(nextFile !== null && nextFile !== recordedFile);
	if (!request.items.length) {
		/** @type {number[]} */
		const existingRemovalIds = [];
		for (const id of request.removeIds) {
			const existing = stmts.findDoc.get(request.sessionId, id);
			if (existing) existingRemovalIds.push(existing.id);
		}
		if (!existingRemovalIds.length && !needsSessionWrite) return null;
		db.transaction(() => {
			if (needsSessionWrite) {
				stmts.upsertSession.run(request.sessionId, nextFile);
				recordedSessions.set(
					request.sessionId,
					nextFile ?? recordedFile ?? null,
				);
			}
			for (const rowId of existingRemovalIds) {
				stmts.removeTerms.run(rowId);
				stmts.removeDocById.run(rowId);
			}
		}).immediate();
		if (existingRemovalIds.length) searchScope = undefined;
		return null;
	}
	let mutated = false;
	db.transaction(() => {
		if (needsSessionWrite) {
			stmts.upsertSession.run(request.sessionId, nextFile);
			recordedSessions.set(request.sessionId, nextFile ?? recordedFile ?? null);
		}
		for (const id of request.removeIds) {
			const existing = stmts.findDoc.get(request.sessionId, id);
			if (existing) {
				stmts.removeTerms.run(existing.id);
				stmts.removeDocById.run(existing.id);
				mutated = true;
			}
		}
		for (const item of request.items) {
			if (excluded(item.item_id)) continue;
			const fingerprint = createHash("sha256")
				.update(item.content)
				.digest("hex");
			const existing = stmts.findDoc.get(request.sessionId, item.item_id);
			if (existing?.fingerprint === fingerprint) continue;
			const id =
				existing?.id ??
				Number(
					stmts.insertDoc.run(request.sessionId, item.item_id, fingerprint)
						.lastInsertRowid,
				);
			if (existing) {
				stmts.removeTerms.run(id);
				stmts.updateDoc.run(fingerprint, id);
			}
			stmts.addTerms.run(id, item.content);
			mutated = true;
		}
	}).immediate();
	if (mutated) searchScope = undefined;
	return null;
}

// The temp table belongs to this worker, but document row IDs can change on
// another SQLite connection. Reuse only an exact ordered scope at the same revision.
/** @type {{sessionId:string; token:number; ids:string[]; revision:number} | undefined} */
let searchScope;
/** @param {Extract<SearchRequest, {action:"search"}>} request */
function search(request) {
	const { db, stmts } = open();
	return db.transaction(() => {
		const revision = stmts.dataVersion.get()?.data_version;
		const { sessionId, ids, scopeToken } = request;
		const previous = searchScope;
		if (!ids) {
			if (
				revision === undefined ||
				!previous ||
				previous.sessionId !== sessionId ||
				previous.token !== scopeToken ||
				previous.revision !== revision
			) {
				return null;
			}
			const select = request.recentFirst
				? stmts.searchRecent
				: stmts.searchRanked;
			/** @type {string[]} */
			const matched = [];
			for (const row of select.all(request.match, request.limit + 1)) {
				const id = previous.ids[row.position];
				if (id !== undefined) matched.push(id);
			}
			return matched;
		}
		let scopeValid =
			revision !== undefined &&
			previous?.sessionId === sessionId &&
			previous.revision === revision &&
			previous.ids.length === ids.length;
		if (scopeValid && previous) {
			for (let i = 0; i < ids.length; i++) {
				if (ids[i] !== previous.ids[i]) {
					scopeValid = false;
					break;
				}
			}
		}
		if (!scopeValid) {
			stmts.clearScope.run();
			if (ids.length <= 64) {
				for (let position = 0; position < ids.length; position++) {
					const id = ids[position];
					if (id !== undefined)
						stmts.insertScopeByLookup.run(position, sessionId, id);
				}
			} else {
				const docIds = new Map();
				for (const row of stmts.listSessionDocs.all(sessionId)) {
					docIds.set(row.item_id, row.id);
				}
				/** @type {number[]} */
				const batch = [];
				for (let position = 0; position < ids.length; position++) {
					const id = ids[position];
					const docId = id === undefined ? undefined : docIds.get(id);
					if (docId === undefined) continue;
					batch.push(docId, position);
					if (batch.length === SCOPE_BATCH_SIZE * 2) {
						stmts.insertScopeBatch.run(...batch);
						batch.length = 0;
					}
				}
				for (let i = 0; i < batch.length; i += 2) {
					const docId = batch[i];
					const position = batch[i + 1];
					if (docId !== undefined && position !== undefined) {
						stmts.insertScopeDirect.run(docId, position);
					}
				}
			}
			searchScope =
				revision === undefined
					? undefined
					: { sessionId, token: scopeToken, ids, revision };
		} else if (previous) {
			previous.token = scopeToken;
		}
		const select = request.recentFirst
			? stmts.searchRecent
			: stmts.searchRanked;
		/** @type {string[]} */
		const matched = [];
		for (const row of select.all(request.match, request.limit + 1)) {
			const id = ids[row.position];
			if (id !== undefined) matched.push(id);
		}
		return matched;
	})();
}
/** @param {string} activeSessionId
 * @param {Record<string,string|null>} sources
 * @returns {PruneResult}
 */
function prune(activeSessionId, sources) {
	searchScope = undefined;
	const result = {
		removed: 0,
		unknownPaths: 0,
		inaccessible: 0,
		storageBusy: false,
	};
	// Prune does not create an index for users who never enabled ranking.
	if (!database && !existsSync(workerData.path)) return result;
	const { db } = open();
	// A source can acquire a saved path after indexing. Borrow proven ownership
	// before Notes removes its missing-file records; never infer unknown paths.
	db.transaction(() => {
		const source = db.prepare(
			"INSERT INTO history_sessions SELECT DISTINCT session_id, ? FROM history_documents WHERE session_id = ? ON CONFLICT(session_id) DO UPDATE SET file_path = coalesce(excluded.file_path, file_path)",
		);
		for (const [id, file] of Object.entries(sources)) source.run(file, id);
	}).immediate();
	/** @type {import("./sqlite.mjs").Statement<[], {session_id:string;file_path:string|null}>} */
	const owners = db.prepare(`
		SELECT session_id, file_path FROM history_sessions
		UNION SELECT DISTINCT session_id, NULL FROM history_documents
		WHERE session_id NOT IN (SELECT session_id FROM history_sessions)
	`);
	const sessions = owners.all();
	const removeTerms = db.prepare(
		"DELETE FROM history_terms WHERE rowid IN (SELECT id FROM history_documents WHERE session_id = ?)",
	);
	const removeDocs = db.prepare(
		"DELETE FROM history_documents WHERE session_id = ?",
	);
	const removeSession = db.prepare(
		"DELETE FROM history_sessions WHERE session_id = ?",
	);
	const remove = db.transaction(
		/** @param {string} id */ (id) => {
			removeTerms.run(id);
			removeDocs.run(id);
			removeSession.run(id);
		},
	);
	for (const session of sessions) {
		if (session.session_id === activeSessionId) continue;
		if (!session.file_path) {
			result.unknownPaths++;
			continue;
		}
		try {
			statSync(session.file_path);
		} catch (error) {
			if (
				error instanceof Error &&
				"code" in error &&
				error.code === "ENOENT"
			) {
				remove.immediate(session.session_id);
				recordedSessions.delete(session.session_id);
				result.removed++;
			} else result.inaccessible++;
		}
	}
	// Manual maintenance only: merge FTS deletion segments, reclaim free pages,
	// then truncate the WAL. Other live agents may hold a reader/writer lock.
	try {
		db.exec("INSERT INTO history_terms(history_terms) VALUES ('optimize')");
		db.exec("VACUUM");
		/** @type {import("./sqlite.mjs").Statement<[], {busy:number}>} */
		const checkpoint = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)");
		result.storageBusy = checkpoint.all().some((row) => row.busy !== 0);
	} catch (error) {
		if (
			error instanceof Error &&
			"code" in error &&
			typeof error.code === "string" &&
			error.code.startsWith("SQLITE_BUSY")
		)
			result.storageBusy = true;
		else throw error;
	}
	return result;
}
const port = parentPort;
if (!port) throw new Error("History search must run in its worker thread");
let queue = Promise.resolve();
port.on(
	"message",
	/** @param {{id:number;request:SearchRequest}} message */
	({ id, request }) => {
		// Source reconciliation is asynchronous; preserve the worker's former
		// synchronous request order so a search cannot overtake index cleanup.
		queue = queue.then(async () => {
			try {
				let value;
				if (request.action === "prune_session") {
					if (database || existsSync(workerData.path)) {
						const { modified } = await pruneSession(
							open().db,
							request.sessionId,
							request.file,
						);
						if (modified) searchScope = undefined;
					}
					value = null;
				} else
					value =
						request.action === "index"
							? await index(request)
							: request.action === "search"
								? search(request)
								: prune(request.activeSessionId, request.sources);
				port.postMessage(/** @satisfies {SearchResponse} */ ({ id, value }));
			} catch (error) {
				port.postMessage(
					/** @satisfies {SearchResponse} */ ({
						id,
						error: error instanceof Error ? error.message : String(error),
					}),
				);
			}
		});
	},
);
