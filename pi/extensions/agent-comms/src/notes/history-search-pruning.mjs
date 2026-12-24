import { open, stat } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

/** @typedef {{pruned:false; file:string; sessionId:string; dev:bigint; ino:bigint; size:bigint; mtimeNs:bigint; ctimeNs:bigint}} UnprunedCache */
/** @typedef {{pruned:true; file:string; sessionId:string; generation:string; byteSize:number; dev:bigint; ino:bigint; size:bigint; mtimeNs:bigint; ctimeNs:bigint; surviving:Set<string>; excluded:Set<string>}} PrunedHistory */
/** @typedef {UnprunedCache | PrunedHistory} PruningCache */

/** The live SessionManager still contains old text until restart. Read the committed
 * source so later indexing, settings toggles and /reload cannot resurrect its terms.
 */
export function createHistoryPruning() {
	/** @type {PruningCache | undefined} */
	let cached;
	const empty = () => false;
	/** @param {import("./sqlite.mjs").Database} db
	 * @param {string} sessionId
	 * @param {string | undefined} file
	 * @returns {Promise<{excluded:(id:string) => boolean; modified:boolean}>}
	 */
	return async (db, sessionId, file) => {
		if (!file) return { excluded: empty, modified: false };
		let initialStat;
		try {
			initialStat = await stat(file, { bigint: true });
		} catch (error) {
			// A new Pi session may not have flushed its first message yet.
			if (error instanceof Error && "code" in error && error.code === "ENOENT")
				return { excluded: empty, modified: false };
			throw error;
		}
		if (
			cached &&
			cached.file === file &&
			cached.sessionId === sessionId &&
			cached.dev === initialStat.dev &&
			cached.ino === initialStat.ino &&
			cached.size === initialStat.size &&
			cached.mtimeNs === initialStat.mtimeNs &&
			cached.ctimeNs === initialStat.ctimeNs
		) {
			return {
				excluded: cached.pruned ? exclusion(cached) : empty,
				modified: false,
			};
		}
		let input;
		try {
			input = await open(file, "r");
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT")
				return { excluded: empty, modified: false };
			throw error;
		}
		try {
			const info = await input.stat({ bigint: true });
			const byteSize = Number(info.size);
			if (!byteSize) {
				cached = {
					pruned: false,
					file,
					sessionId,
					dev: info.dev,
					ino: info.ino,
					size: info.size,
					mtimeNs: info.mtimeNs,
					ctimeNs: info.ctimeNs,
				};
				return { excluded: empty, modified: false };
			}
			const header = await readFirstRecord(input, byteSize);
			if (header?.type !== "session" || header.id !== sessionId)
				throw new Error("History source identity changed");
			const marker = header.notesPruning;
			if (marker === undefined) {
				cached = {
					pruned: false,
					file,
					sessionId,
					dev: info.dev,
					ino: info.ino,
					size: info.size,
					mtimeNs: info.mtimeNs,
					ctimeNs: info.ctimeNs,
				};
				return { excluded: empty, modified: false };
			}
			if (
				marker?.version !== 1 ||
				marker.sessionId !== sessionId ||
				typeof marker.generation !== "string"
			)
				throw new Error("Invalid history pruning marker");
			const previous =
				cached?.pruned &&
				cached.file === file &&
				cached.sessionId === sessionId &&
				cached.generation === marker.generation &&
				cached.byteSize <= byteSize
					? cached
					: undefined;
			const incremental = previous !== undefined;
			if (previous?.byteSize === byteSize) {
				previous.dev = info.dev;
				previous.ino = info.ino;
				previous.size = info.size;
				previous.mtimeNs = info.mtimeNs;
				previous.ctimeNs = info.ctimeNs;
				return { excluded: exclusion(previous), modified: false };
			}
			/** @type {PrunedHistory} */
			const source = previous ?? {
				pruned: true,
				file,
				sessionId,
				generation: marker.generation,
				byteSize: 0,
				dev: info.dev,
				ino: info.ino,
				size: info.size,
				mtimeNs: info.mtimeNs,
				ctimeNs: info.ctimeNs,
				surviving: new Set(),
				excluded: new Set(),
			};
			// A failed suffix scan invalidates mutated cache sets. Ordinary appends
			// scan only their suffix, not the full session or every indexed document.
			cached = undefined;
			for await (const entry of records(input, source.byteSize, byteSize)) {
				if (!incremental && entry.type === "session") continue;
				if (typeof entry.id !== "string" || source.surviving.has(entry.id))
					throw new Error("Invalid history source entry identity");
				source.surviving.add(entry.id);
				const message = entry.type === "message" ? entry.message : undefined;
				if (
					(entry.type === "custom" &&
						entry.customType === "notes-compaction:pruned:v1") ||
					(["user", "assistant"].includes(message?.role) &&
						!visibleText(message.content))
				)
					source.excluded.add(entry.id);
			}
			source.byteSize = byteSize;
			source.dev = info.dev;
			source.ino = info.ino;
			source.size = info.size;
			source.mtimeNs = info.mtimeNs;
			source.ctimeNs = info.ctimeNs;
			const excluded = exclusion(source);
			let modified = false;
			if (!incremental) {
				const removeTerms = db.prepare(
					"DELETE FROM history_terms WHERE rowid = ?",
				);
				const removeDocument = db.prepare(
					"DELETE FROM history_documents WHERE id = ?",
				);
				/** @type {import("./sqlite.mjs").Statement<[string], {id:number; item_id:string}>} */
				const documents = db.prepare(
					"SELECT id, item_id FROM history_documents WHERE session_id = ?",
				);
				db.transaction(() => {
					for (const row of documents.all(sessionId)) {
						if (!excluded(row.item_id)) continue;
						removeTerms.run(row.id);
						removeDocument.run(row.id);
						modified = true;
					}
				}).immediate();
			}
			cached = source;
			return { excluded, modified };
		} finally {
			await input.close();
		}
	};
}

/** Read only the first JSONL line without allocating a 64KB buffer on unpruned sessions.
 * @param {import("node:fs/promises").FileHandle} input
 * @param {number} size
 */
async function readFirstRecord(input, size) {
	const chunkSize = Math.min(4096, size);
	const buffer = Buffer.allocUnsafe(chunkSize);
	const decoder = new StringDecoder("utf8");
	let pending = "";
	for (let position = 0; position < size;) {
		const { bytesRead } = await input.read(
			buffer,
			0,
			Math.min(buffer.length, size - position),
			position,
		);
		if (!bytesRead)
			throw new Error("History source changed during reconciliation");
		position += bytesRead;
		pending += decoder.write(buffer.subarray(0, bytesRead));
		const end = pending.indexOf("\n");
		if (end >= 0) return JSON.parse(pending.slice(0, end));
	}
	pending += decoder.end();
	if (pending.length)
		throw new Error(
			"History source has an incomplete record; retry after the turn completes",
		);
	return undefined;
}

/** @param {import("node:fs/promises").FileHandle} input @param {number} start @param {number} size */
async function* records(input, start, size) {
	const buffer = Buffer.allocUnsafe(64 * 1024);
	const decoder = new StringDecoder("utf8");
	let pending = "";
	for (let position = start; position < size;) {
		const { bytesRead } = await input.read(
			buffer,
			0,
			Math.min(buffer.length, size - position),
			position,
		);
		if (!bytesRead)
			throw new Error("History source changed during reconciliation");
		position += bytesRead;
		pending += decoder.write(buffer.subarray(0, bytesRead));
		let offset = 0;
		let end;
		while ((end = pending.indexOf("\n", offset)) >= 0) {
			yield JSON.parse(pending.slice(offset, end));
			offset = end + 1;
		}
		pending = pending.slice(offset);
	}
	pending += decoder.end();
	if (pending.length)
		throw new Error(
			"History source has an incomplete record; retry after the turn completes",
		);
}

/** @param {PrunedHistory} source */
function exclusion(source) {
	/** @param {string} id */
	return (id) => !source.surviving.has(id) || source.excluded.has(id);
}

/** @param {unknown} content */
function visibleText(content) {
	return typeof content === "string"
		? content.length > 0
		: Array.isArray(content) &&
				content.some((part) => part?.type === "text" && part.text?.length > 0);
}
