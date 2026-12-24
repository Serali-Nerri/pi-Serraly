import { setImmediate } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import type {
	PruneResult,
	SearchItem,
	SearchRequest,
	SearchResponse,
} from "./history-search-protocol.js";
import { HistoryPages } from "./history-windows.js";

const UNAVAILABLE =
	"History request failed. Use list/read or ask user to check /notes.";

/** Worker owns derived storage; JSONL and the caller own content and scope. */
export class HistorySearch {
	readonly pages = new HistoryPages();
	private worker: Worker | undefined;
	private sessionId: string | undefined;
	private file: string | undefined;
	private sequence = 0;
	private indexed = new Map<string, SearchItem>();
	private excluded = new Set<string>();
	private indexing: Promise<void> | undefined;
	private generation = 0;
	private scopeSequence = 0;
	private lastScope:
		| {
				sessionId: string;
				token: number;
				items: readonly SearchItem[];
		  }
		| undefined;
	private pending = new Map<
		number,
		{
			resolve: (value: string[] | PruneResult | null) => void;
			reject: (error: Error) => void;
		}
	>();
	private readonly path: string;
	constructor(path: string) {
		this.path = path;
	}

	setSession(sessionId: string | undefined, file?: string): boolean {
		if (sessionId === this.sessionId) {
			this.file = file ?? this.file;
			return false;
		}
		this.close();
		this.sessionId = sessionId;
		this.file = file;
		return true;
	}

	isEnabled(sessionId: string): boolean {
		return this.sessionId === sessionId;
	}

	private start(): Worker {
		if (this.worker) return this.worker;
		// Workers run outside jiti. Checked JavaScript also works when the
		// published source package is installed beneath node_modules.
		const worker = new Worker(
			new URL("./history-search-worker.mjs", import.meta.url),
			{
				workerData: { path: this.path },
				execArgv: [],
			},
		);
		this.worker = worker;
		worker.on("message", (response: SearchResponse) => {
			if (worker !== this.worker) return;
			const pending = this.pending.get(response.id);
			if (!pending) return;
			this.pending.delete(response.id);
			if ("error" in response) {
				const error = new Error(UNAVAILABLE, { cause: response.error });
				pending.reject(error);
				this.stop(error);
			} else pending.resolve(response.value);
			if (!this.pending.size) worker.unref();
		});
		const failed = (cause: unknown) => {
			if (worker !== this.worker) return;
			this.stop(new Error(UNAVAILABLE, { cause }));
		};
		worker.on("error", failed);
		worker.on("exit", (code) =>
			failed(new Error(`History worker exited (${code})`)),
		);
		return worker;
	}

	private request(
		request: SearchRequest,
		signal?: AbortSignal,
	): Promise<string[] | PruneResult | null> {
		signal?.throwIfAborted();
		return new Promise((resolve, reject) => {
			const id = ++this.sequence;
			const abort = () => {
				// SQLite is synchronous inside the worker. Termination is the only
				// cancellation that also stops CPU/IO and rolls back its transaction.
				this.stop(
					new Error("History search cancelled; retry the query", {
						cause: signal?.reason,
					}),
				);
			};
			const finish = () => signal?.removeEventListener("abort", abort);
			try {
				const worker = this.start();
				this.pending.set(id, {
					resolve: (value) => {
						finish();
						resolve(value);
					},
					reject: (error) => {
						finish();
						reject(error);
					},
				});
				signal?.addEventListener("abort", abort, { once: true });
				worker.ref();
				worker.postMessage({ id, request });
			} catch (cause) {
				finish();
				this.pending.delete(id);
				reject(new Error(UNAVAILABLE, { cause }));
			}
		});
	}

	async index(
		sessionId: string,
		items: readonly SearchItem[],
		signal?: AbortSignal,
		excludedIds?: readonly string[],
	): Promise<void> {
		signal?.throwIfAborted();
		if (!this.isEnabled(sessionId)) return;
		const removeIds: string[] = [];
		if (excludedIds) {
			for (let i = 0; i < excludedIds.length; i++) {
				const id = excludedIds[i]!;
				if (!this.excluded.has(id)) {
					removeIds.push(id);
					this.excluded.add(id);
				}
			}
		}
		for (const id of removeIds) this.indexed.delete(id);
		const changed: SearchItem[] = [];
		for (let i = 0; i < items.length; i++) {
			const item = items[i]!;
			const existing = this.indexed.get(item.item_id);
			if (
				!existing ||
				(existing !== item && existing.content !== item.content)
			) {
				changed.push(item);
			}
		}
		if (!changed.length && !removeIds.length) {
			// Cache hits still yield: consecutive tool turns must not monopolize
			// the UI through an uninterrupted chain of resolved promises.
			await (this.indexing ?? setImmediate());
			return;
		}
		for (const item of changed) {
			this.indexed.set(item.item_id, item);
			this.excluded.delete(item.item_id);
		}
		const generation = this.generation;
		const previous = this.indexing;
		const work = (async () => {
			await previous;
			let offset = 0;
			do {
				if (generation !== this.generation)
					throw new Error("History session changed; retry the query");
				// Bound structured-clone stalls as well as worker work. The next
				// batch waits for completion; searches await the whole index fence.
				const batch: SearchItem[] = [];
				let chars = 0;
				while (
					offset < changed.length &&
					batch.length < 128 &&
					chars < 1_000_000
				) {
					const item = changed[offset++]!;
					batch.push({ item_id: item.item_id, content: item.content });
					chars += item.content.length;
				}
				await this.request(
					{
						action: "index",
						sessionId,
						file: this.file,
						items: batch,
						removeIds: offset <= batch.length ? removeIds : [],
					},
					signal,
				);
			} while (offset < changed.length);
		})();
		this.indexing = work;
		try {
			await work;
		} catch (error) {
			if (generation === this.generation)
				this.stop(
					error instanceof Error
						? error
						: new Error("History indexing failed", { cause: error }),
				);
			throw error;
		} finally {
			if (this.indexing === work) this.indexing = undefined;
		}
	}

	async search<T extends SearchItem>(
		sessionId: string,
		items: readonly T[],
		query: string,
		limit: number,
		recentFirst: boolean,
		signal?: AbortSignal,
	): Promise<T[]> {
		if (!this.isEnabled(sessionId))
			throw new Error("Ranked history search is not enabled for this session");
		const words = [
			...new Set(query.toLowerCase().match(/[\p{L}\p{N}\p{M}\p{Co}]+/gu)),
		];
		if (!words.length)
			throw new Error("Supply at least one word or number to search history");
		if (!items.length) return [];
		const session = this.sessionId;
		await this.index(sessionId, items, signal);
		signal?.throwIfAborted();
		if (session !== this.sessionId)
			throw new Error("History session changed; retry the query");
		const match = words.map((word) => `"${word}"`).join(" AND ");
		let reuseScope =
			this.lastScope?.sessionId === sessionId &&
			this.lastScope.items.length === items.length;
		if (reuseScope && this.lastScope) {
			const prev = this.lastScope.items;
			for (let i = 0; i < items.length; i++) {
				if (items[i] !== prev[i]) {
					reuseScope = false;
					break;
				}
			}
		}
		let ids: string[] | PruneResult | null;
		if (reuseScope && this.lastScope) {
			ids = await this.request(
				{
					action: "search",
					sessionId,
					scopeToken: this.lastScope.token,
					match,
					limit,
					recentFirst,
				},
				signal,
			);
			if (ids === null) {
				const token = ++this.scopeSequence;
				this.lastScope = { sessionId, token, items: items.slice() };
				ids = await this.request(
					{
						action: "search",
						sessionId,
						ids: items.map((item) => item.item_id),
						scopeToken: token,
						match,
						limit,
						recentFirst,
					},
					signal,
				);
			}
		} else {
			const token = ++this.scopeSequence;
			this.lastScope = { sessionId, token, items: items.slice() };
			ids = await this.request(
				{
					action: "search",
					sessionId,
					ids: items.map((item) => item.item_id),
					scopeToken: token,
					match,
					limit,
					recentFirst,
				},
				signal,
			);
		}
		if (!Array.isArray(ids)) throw new Error(UNAVAILABLE);
		if (!ids.length) return [];
		if (ids.length <= 32 && items.length > 128) {
			const wanted = new Set(ids);
			const matched = new Map<string, T>();
			for (let i = 0; i < items.length; i++) {
				const item = items[i]!;
				if (wanted.has(item.item_id)) {
					matched.set(item.item_id, item);
					if (matched.size === wanted.size) break;
				}
			}
			return ids.map((id) => matched.get(id)!);
		}
		const scope = new Map(items.map((item) => [item.item_id, item]));
		return ids.map((id) => scope.get(id)!);
	}

	async pruneSession(sessionId: string, file: string): Promise<void> {
		await this.request({ action: "prune_session", sessionId, file });
	}

	async prune(
		activeSessionId: string,
		sources: Record<string, string | null> = {},
	): Promise<PruneResult> {
		const result = await this.request({
			action: "prune",
			activeSessionId,
			sources,
		});
		if (!result || Array.isArray(result)) throw new Error(UNAVAILABLE);
		return result;
	}

	private stop(error: Error): void {
		this.generation++;
		const worker = this.worker;
		this.worker = undefined;
		for (const pending of this.pending.values()) pending.reject(error);
		this.pending.clear();
		this.indexed.clear();
		this.excluded.clear();
		this.lastScope = undefined;
		this.indexing = undefined;
		if (worker) void worker.terminate();
	}

	close(): void {
		this.stop(new Error("History session changed; retry the query"));
		this.pages.clear();
		this.sessionId = undefined;
		this.file = undefined;
	}
}
