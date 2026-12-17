import { Socket } from "node:net";
import {
	type CoreNotification,
	type CoreObject,
	decodeFrameHeader,
	encodeFrame,
	HEADER_BYTES,
	notification,
	object,
	response,
	snapshot,
} from "./protocol.js";

export interface CoreRequestOptions {
	signal?: AbortSignal;
	/** Includes connection time. Default: 30 seconds. */
	timeoutMs?: number;
}

export interface CoreEventFilter {
	terminal?: string;
	children_of?: string;
	labels?: Record<string, string>;
}

export interface CoreSubscribeOptions extends CoreRequestOptions {
	/** Maximum silence after the snapshot. Default: 45 seconds (Core heartbeats every 15). */
	idleTimeoutMs?: number;
}

export interface CoreSubscription {
	/** Resolves once: undefined for explicit close, otherwise the failure/abort reason. */
	closed: Promise<Error | undefined>;
	close(): void;
}

function timeout(value: number): number {
	if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) {
		throw new Error(
			"Core timeout must be a positive integer below 2147483648 ms",
		);
	}
	return value;
}

function failure(value: unknown): Error {
	return value instanceof Error ? value : new Error(String(value));
}

function timedOut(): Error {
	const error = new Error("Core connection timed out");
	error.name = "TimeoutError";
	return error;
}

function remainingMs(deadline: number): number {
	const remaining = Math.ceil(deadline - performance.now());
	if (remaining <= 0) throw timedOut();
	return remaining;
}

const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
const HANDSHAKE_MAX_BYTES = 64 * 1024;

function aborted(signal?: AbortSignal): Error {
	const error = new Error("Core connection cancelled", {
		cause: signal?.reason,
	});
	error.name = "AbortError";
	return error;
}

class FramedUnsupportedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "FramedUnsupportedError";
	}
}

/** Plain NDJSON only. Core dedicates a connection to events after subscribing. */
class PlainConnection {
	private readonly socket = new Socket();
	private ended = false;
	private chunks: Buffer[] = [];
	private bufferedBytes = 0;
	private timer: NodeJS.Timeout | undefined;
	private readonly options: CoreRequestOptions;
	private readonly onMessage: (message: CoreObject) => void;
	private readonly onClose: (error: Error | undefined) => void;
	private readonly abort = () => {
		this.close(aborted(this.options.signal));
	};

	constructor(
		options: CoreRequestOptions,
		onMessage: (message: CoreObject) => void,
		onClose: (error: Error | undefined) => void,
	) {
		this.options = options;
		this.onMessage = onMessage;
		this.onClose = onClose;
	}

	start(socketPath: string, payload: string): void {
		this.socket.on("data", (chunk: Buffer) => this.receive(chunk));
		this.socket.on("error", (error) => this.close(error));
		this.socket.on("close", () =>
			this.close(new Error("Core connection closed")),
		);
		this.options.signal?.addEventListener("abort", this.abort, { once: true });
		if (this.options.signal?.aborted) return this.abort();
		this.setTimeout(this.options.timeoutMs ?? 30_000);
		try {
			this.socket.connect(socketPath, () => this.socket.write(payload));
		} catch (error) {
			this.close(failure(error));
		}
	}

	setTimeout(ms: number): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = setTimeout(() => this.close(timedOut()), ms);
	}

	close(error?: Error): void {
		if (this.ended) return;
		this.ended = true;
		if (this.timer) clearTimeout(this.timer);
		this.options.signal?.removeEventListener("abort", this.abort);
		this.socket.destroy();
		this.chunks = [];
		this.bufferedBytes = 0;
		this.onClose(error);
	}

	private receive(chunk: Buffer): void {
		if (this.ended) return;
		try {
			let offset = 0;
			while (offset < chunk.length && !this.ended) {
				const nl = chunk.indexOf(0x0a, offset);
				if (nl === -1) {
					const slice = offset === 0 ? chunk : chunk.subarray(offset);
					this.bufferedBytes += slice.length;
					if (this.bufferedBytes > MAX_MESSAGE_BYTES) {
						throw new Error("Core JSON-RPC message exceeds 32 MiB");
					}
					if (slice.length > 0) this.chunks.push(slice);
					break;
				}
				const segment = chunk.subarray(offset, nl);
				const totalBytes = this.bufferedBytes + segment.length;
				if (totalBytes > MAX_MESSAGE_BYTES) {
					throw new Error("Core JSON-RPC message exceeds 32 MiB");
				}
				let lineBuffer: Buffer;
				if (this.chunks.length === 0) {
					lineBuffer = segment;
				} else {
					this.chunks.push(segment);
					lineBuffer = Buffer.concat(this.chunks, totalBytes);
					this.chunks = [];
				}
				this.bufferedBytes = 0;
				offset = nl + 1;
				const line = lineBuffer.toString("utf8");
				if (line.trim()) this.onMessage(object(JSON.parse(line)));
			}
		} catch (error) {
			this.close(failure(error));
		}
	}
}

interface PendingRpc {
	resolve: (result: unknown) => void;
	reject: (error: Error) => void;
	cleanup: () => void;
}

/** Persistent framed channel-0 connection for multiplexed Core JSON-RPC requests. */
class FramedConnection {
	private readonly socket = new Socket();
	private readonly pending = new Map<number, PendingRpc>();
	private readonly onClose: () => void;
	private chunks: Buffer[] = [];
	private bufferedBytes = 0;
	private nextId = 0;
	private framed = false;
	private ended = false;
	private handshakeTimer: NodeJS.Timeout | undefined;
	private resolveReady: () => void = () => {};
	private rejectReady: (error: Error) => void = () => {};
	readonly ready: Promise<void>;

	constructor(socketPath: string, onClose: () => void) {
		this.onClose = onClose;
		this.ready = new Promise<void>((resolve, reject) => {
			this.resolveReady = resolve;
			this.rejectReady = reject;
		});
		// Prevent unhandled rejections if handshake fails before a caller awaits ready.
		this.ready.catch(() => undefined);
		this.handshakeTimer = setTimeout(() => this.close(timedOut()), 15_000);
		this.socket.on("data", (chunk: Buffer) => this.receive(chunk));
		this.socket.on("error", (error) => this.close(failure(error)));
		this.socket.on("close", () =>
			this.close(new Error("Core connection closed")),
		);
		try {
			this.socket.connect(socketPath, () => {
				this.socket.write(
					'{"jsonrpc":"2.0","id":0,"method":"hello","params":{"framed":true}}\n',
				);
			});
		} catch (error) {
			this.close(failure(error));
		}
	}

	get isClosed(): boolean {
		return this.ended;
	}

	async request(
		method: string,
		params: CoreObject,
		options: CoreRequestOptions,
		deadline: number,
	): Promise<unknown> {
		if (options.signal?.aborted) throw aborted(options.signal);
		if (this.ended) throw new Error("Core connection closed");

		if (!this.framed) {
			await this.waitReady(remainingMs(deadline), options.signal);
		}
		if (options.signal?.aborted) throw aborted(options.signal);
		if (this.ended) throw new Error("Core connection closed");

		const id = ++this.nextId;
		const payload = Buffer.from(
			JSON.stringify({ jsonrpc: "2.0", id, method, params }),
			"utf8",
		);
		return new Promise((resolve, reject) => {
			let settled = false;
			const finish = (fn: () => void) => {
				if (settled) return;
				settled = true;
				entry.cleanup();
				this.pending.delete(id);
				if (this.pending.size === 0 && !this.ended) this.socket.unref();
				fn();
			};
			const onAbort = () => finish(() => reject(aborted(options.signal)));
			const timer = setTimeout(
				() => finish(() => reject(timedOut())),
				remainingMs(deadline),
			);
			const entry: PendingRpc = {
				resolve: (result) => finish(() => resolve(result)),
				reject: (error) => finish(() => reject(error)),
				cleanup: () => {
					clearTimeout(timer);
					options.signal?.removeEventListener("abort", onAbort);
				},
			};
			options.signal?.addEventListener("abort", onAbort, { once: true });
			if (this.pending.size === 0) this.socket.ref();
			this.pending.set(id, entry);
			try {
				this.socket.write(encodeFrame(0, 0, payload));
			} catch (error) {
				this.close(failure(error));
			}
		});
	}

	close(error?: Error): void {
		if (this.ended) return;
		this.ended = true;
		if (this.handshakeTimer) {
			clearTimeout(this.handshakeTimer);
			this.handshakeTimer = undefined;
		}
		const reason = error ?? new Error("Core request closed");
		this.rejectReady(reason);
		const entries = [...this.pending.values()];
		this.pending.clear();
		for (const entry of entries) entry.reject(reason);
		this.socket.destroy();
		this.chunks = [];
		this.bufferedBytes = 0;
		this.onClose();
	}

	private waitReady(ms: number, signal?: AbortSignal): Promise<void> {
		return new Promise((resolve, reject) => {
			let settled = false;
			const done = (fn: () => void) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
				fn();
			};
			const onAbort = () => done(() => reject(aborted(signal)));
			const timer = setTimeout(() => done(() => reject(timedOut())), ms);
			signal?.addEventListener("abort", onAbort, { once: true });
			this.ready.then(
				() => done(resolve),
				(error: unknown) => done(() => reject(failure(error))),
			);
		});
	}

	private peekHeader(): Buffer {
		const first = this.chunks[0]!;
		if (first.length >= HEADER_BYTES) return first;
		const header = Buffer.allocUnsafe(HEADER_BYTES);
		let copied = 0;
		for (const part of this.chunks) {
			const take = Math.min(part.length, HEADER_BYTES - copied);
			part.copy(header, copied, 0, take);
			copied += take;
			if (copied === HEADER_BYTES) break;
		}
		return header;
	}

	private takeBytes(count: number): Buffer {
		if (count === 0) return Buffer.alloc(0);
		this.bufferedBytes -= count;
		const first = this.chunks[0]!;
		if (first.length === count) {
			this.chunks.shift();
			return first;
		}
		if (first.length > count) {
			this.chunks[0] = first.subarray(count);
			return first.subarray(0, count);
		}
		const result = Buffer.allocUnsafe(count);
		let offset = 0;
		while (offset < count) {
			const head = this.chunks[0]!;
			const remaining = count - offset;
			if (head.length <= remaining) {
				head.copy(result, offset);
				offset += head.length;
				this.chunks.shift();
			} else {
				head.copy(result, offset, 0, remaining);
				this.chunks[0] = head.subarray(remaining);
				offset += remaining;
			}
		}
		return result;
	}

	private receive(chunk: Buffer): void {
		if (this.ended || chunk.length === 0) return;
		this.chunks.push(chunk);
		this.bufferedBytes += chunk.length;
		try {
			if (!this.framed) {
				let searchOffset = 0;
				let nlPos = -1;
				for (const part of this.chunks) {
					const idx = part.indexOf(0x0a);
					if (idx !== -1) {
						nlPos = searchOffset + idx;
						break;
					}
					searchOffset += part.length;
				}
				if (nlPos === -1) {
					if (this.bufferedBytes > HANDSHAKE_MAX_BYTES) {
						throw new FramedUnsupportedError("Core handshake is too large");
					}
					return;
				}
				if (nlPos > HANDSHAKE_MAX_BYTES) {
					throw new FramedUnsupportedError("Core handshake is too large");
				}
				const lineBuf = this.takeBytes(nlPos);
				this.takeBytes(1); // consume newline
				let reply: CoreObject;
				try {
					reply = object(JSON.parse(lineBuf.toString("utf8")));
					const result = object(response(reply, 0));
					if (result["framed"] !== true) {
						throw new FramedUnsupportedError("Core rejected framed mode");
					}
				} catch (error) {
					throw error instanceof FramedUnsupportedError
						? error
						: new FramedUnsupportedError(failure(error).message);
				}
				if (this.handshakeTimer) {
					clearTimeout(this.handshakeTimer);
					this.handshakeTimer = undefined;
				}
				this.framed = true;
				if (this.pending.size === 0) this.socket.unref();
				this.resolveReady();
			}
			while (this.bufferedBytes >= HEADER_BYTES && !this.ended) {
				const { channel, kind, length } = decodeFrameHeader(this.peekHeader());
				if (length > MAX_MESSAGE_BYTES) {
					throw new Error("Core JSON-RPC message exceeds 32 MiB");
				}
				if (this.bufferedBytes < HEADER_BYTES + length) return;
				this.takeBytes(HEADER_BYTES);
				const payload = this.takeBytes(length);
				if (channel !== 0 || kind !== 0) continue;
				const message = object(JSON.parse(payload.toString("utf8")));
				const id = message["id"];
				if (typeof id !== "number") continue;
				const entry = this.pending.get(id);
				if (!entry) continue;
				try {
					entry.resolve(response(message, id));
				} catch (error) {
					entry.reject(failure(error));
				}
			}
		} catch (error) {
			this.close(failure(error));
		}
	}
}

/**
 * Connects only to the supplied local endpoint; never starts or reconnects Core.
 * Cancellation/timeouts close the socket, not a rollback of already accepted work.
 */
export class CoreClient {
	private readonly connections = new Set<PlainConnection>();
	private framed: FramedConnection | undefined;
	private framedUnsupported = false;
	private ended = false;
	private readonly socketPath: string;

	constructor(socketPath: string) {
		if (!socketPath) throw new Error("A Core socket path is required");
		this.socketPath = socketPath;
	}

	/** Result payloads stay unknown: callers validate their chosen released API method. */
	async request(
		method: string,
		params: CoreObject = {},
		options: CoreRequestOptions = {},
	): Promise<unknown> {
		if (method === "events.subscribe") {
			throw new Error("Use CoreClient.subscribe for events");
		}
		if (this.ended) throw new Error("Core client is closed");
		if (method !== "hello" && !this.framedUnsupported) {
			const deadline = performance.now() + timeout(options.timeoutMs ?? 30_000);
			try {
				return await this.getFramed().request(
					method,
					params,
					options,
					deadline,
				);
			} catch (error) {
				// Only a rejected handshake proves the request was never sent.
				if (!(error instanceof FramedUnsupportedError)) throw error;
				this.framedUnsupported = true;
				return this.requestPlain(method, params, {
					...options,
					timeoutMs: remainingMs(deadline),
				});
			}
		}
		return this.requestPlain(method, params, options);
	}

	private getFramed(): FramedConnection {
		if (!this.framed || this.framed.isClosed) {
			const conn = new FramedConnection(this.socketPath, () => {
				if (this.framed === conn) this.framed = undefined;
			});
			this.framed = conn;
		}
		return this.framed;
	}

	private requestPlain(
		method: string,
		params: CoreObject,
		options: CoreRequestOptions,
	): Promise<unknown> {
		return new Promise((resolve, reject) => {
			const connection = this.open(
				method,
				params,
				options,
				(message) => {
					const result = response(message);
					resolve(result);
					connection.close();
				},
				(error) => reject(error ?? new Error("Core request closed")),
			);
		});
	}

	/**
	 * The callback receives the initial snapshot before live events. Replace terminal
	 * state on snapshot/missed; missed also requires refetching any watched documents.
	 * Old events at/below a snapshot are discarded. Sequence gaps are normal with
	 * filters, not proof of loss. No replay or continuity is promised across reconnects.
	 * Callbacks run synchronously; a thrown error closes the subscription.
	 */
	subscribe(
		filter: CoreEventFilter,
		onNotification: (message: CoreNotification) => void,
		options: CoreSubscribeOptions = {},
	): Promise<CoreSubscription> {
		return new Promise((resolve, reject) => {
			const idleTimeout = timeout(options.idleTimeoutMs ?? 45_000);
			let initial = true;
			let floor = 0;
			let resolveClosed: (error: Error | undefined) => void = () => {};
			const closed = new Promise<Error | undefined>((done) => {
				resolveClosed = done;
			});
			const connection = this.open(
				"events.subscribe",
				{ ...filter },
				options,
				(message) => {
					connection.setTimeout(idleTimeout);
					if (initial) {
						const result = object(response(message));
						if (result["channel"] != null)
							throw new Error("Expected a plain Core subscription");
						const state = snapshot(result);
						floor = state.seq;
						initial = false;
						onNotification({ method: "snapshot", ...state });
						resolve({ closed, close: () => connection.close() });
						return;
					}
					const update = notification(message);
					if (update.method === "missed") floor = update.seq;
					if (update.method === "event" && update.event.seq <= floor) return;
					onNotification(update);
				},
				(error) => {
					reject(error ?? new Error("Core subscription closed before ready"));
					resolveClosed(error);
				},
			);
		});
	}

	close(): void {
		this.ended = true;
		const framed = this.framed;
		this.framed = undefined;
		framed?.close();
		for (const connection of this.connections) connection.close();
	}

	/** Local snapshot avoids aggregate terminal.list's remote timeout/omission policy. */
	async localSnapshot(): Promise<{ terminals: CoreObject[] }> {
		let terminals: CoreObject[] | undefined;
		const subscription = await this.subscribe({}, (event) => {
			if (event.method === "snapshot")
				terminals = event.terminals.filter(
					(terminal) =>
						typeof terminal["address"] === "string" &&
						!terminal["address"].includes("/"),
				);
		});
		subscription.close();
		if (!terminals) throw new Error("Core returned no local terminal snapshot");
		return { terminals };
	}

	private open(
		method: string,
		params: CoreObject,
		options: CoreRequestOptions,
		onMessage: (message: CoreObject) => void,
		onClose: (error: Error | undefined) => void,
	): PlainConnection {
		if (this.ended) throw new Error("Core client is closed");
		timeout(options.timeoutMs ?? 30_000);
		const payload = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`;
		const connection = new PlainConnection(options, onMessage, (error) => {
			this.connections.delete(connection);
			onClose(error);
		});
		this.connections.add(connection);
		connection.start(this.socketPath, payload);
		return connection;
	}
}
