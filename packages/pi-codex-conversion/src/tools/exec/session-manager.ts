import {
	normalizePipeOutput,
	truncateOutput,
	truncateToTail,
} from "./output.ts";
import {
	createBridgeSessionRuntime,
	type BridgeExecSession,
	type BridgeSessionHooks,
} from "./bridge-session.ts";
import {
	DEFAULT_EXEC_YIELD_TIME_MS,
	DEFAULT_MAX_EMPTY_WRITE_YIELD_TIME_MS,
	DEFAULT_WRITE_YIELD_TIME_MS,
	clampExecYieldTime,
	clampWriteYieldTime,
	normalizeMinEmptyWriteYieldTime,
	normalizeMinNonInteractiveExecYieldTime,
	resolveExecution,
	resolveShell,
	resolveWorkdir,
} from "./shell.ts";
import { registerAbortHandler, waitForExitOrInactivity } from "./wait.ts";
import {
	makeExecResult,
	makeSnapshotResult,
	makeSnapshotSince,
	snapshotSession,
} from "./results.ts";

export interface UnifiedExecResult {
	chunk_id: string;
	wall_time_seconds: number;
	output: string;
	exit_code?: number | undefined;
	session_id?: number | undefined;
	original_token_count?: number | undefined;
	truncated?: true | undefined;
}

export interface ExecSessionSnapshot {
	id: number;
	command: string;
	running: boolean;
	exitCode?: number | undefined;
	startedAt: number;
	updatedAt: number;
	outputTail: string;
	terminating: boolean;
	completionNotified?: boolean | undefined;
}

export type ExecSessionChangeReason = "start" | "output" | "exit" | "terminate";

export interface ExecCommandInput {
	cmd: string;
	ownerSessionId?: string | undefined;
	workdir?: string | undefined;
	shell?: string | undefined;
	defaultShell?: string | undefined;
	env?: NodeJS.ProcessEnv | undefined;
	tty?: boolean | undefined;
	yield_time_ms?: number | undefined;
	max_yield_time_ms?: number | undefined;
	max_output_tokens?: number | undefined;
	login?: boolean | undefined;
}

export interface WriteStdinInput {
	session_id: number;
	chars?: string | undefined;
	yield_time_ms?: number | undefined;
	max_output_tokens?: number | undefined;
}

type ExecSession = BridgeExecSession & {
	abandoned?: boolean;
	ownerSessionId?: string | undefined;
	completionNotified?: boolean | undefined;
	termination?:
		| {
				delivery: "report" | "silent";
				request: Promise<ExecTerminationStatus>;
		  }
		| undefined;
};

type ExecTerminationStatus = "requested" | "already-exited";

export interface ExecSessionCompletion {
	id: number;
	command: string;
	result: UnifiedExecResult;
}

export type ExecSessionUpdateCallback = (result: UnifiedExecResult) => void;

export interface ExecSessionManager {
	setBaseEnv(env: NodeJS.ProcessEnv): void;
	exec(
		input: ExecCommandInput,
		cwd: string,
		signal?: AbortSignal,
		onUpdate?: ExecSessionUpdateCallback,
	): Promise<UnifiedExecResult>;
	write(
		input: WriteStdinInput,
		signal?: AbortSignal,
		onUpdate?: ExecSessionUpdateCallback,
	): Promise<UnifiedExecResult>;
	getSessionCommand(sessionId: number): string | undefined;
	listSessions(maxOutputChars?: number): ExecSessionSnapshot[];
	backgroundSessions(ownerSessionId: string): ExecSessionSnapshot[];
	runningBackgroundCounts(): ReadonlyMap<string, number>;
	pendingCompletions(ownerSessionId: string): ExecSessionCompletion[];
	acknowledgeCompletions(completions: readonly ExecSessionCompletion[]): void;
	terminateSession(sessionId: number): boolean;
	terminateOwnedSession(
		sessionId: number,
		ownerSessionId: string,
	): Promise<ExecTerminationStatus>;
	onSessionChange(
		listener: (reason: ExecSessionChangeReason) => void,
	): () => void;
	onSessionExit(
		listener: (sessionId: number, command: string) => void,
	): () => void;
	shutdown(): Promise<void>;
}

export interface ExecSessionManagerOptions {
	env?: NodeJS.ProcessEnv | undefined;
	bridgeBinaryPath?: (() => string | undefined) | undefined;
	defaultExecYieldTimeMs?: number | undefined;
	defaultWriteYieldTimeMs?: number | undefined;
	minNonInteractiveExecYieldTimeMs?: number | undefined;
	minEmptyWriteYieldTimeMs?: number | undefined;
	maxEmptyWriteYieldTimeMs?: number | undefined;
	maxSessionBufferChars?: number | undefined;
}

const MAX_COMMAND_HISTORY = 256;
const MAX_COMPLETED_SESSION_HISTORY = 32;
const MAX_COMPLETED_SESSION_OUTPUT_CHARS = 64 * 1024;
const MAX_COMPLETED_SESSION_OUTPUT_TOKENS =
	MAX_COMPLETED_SESSION_OUTPUT_CHARS / 4;
const DEFAULT_MAX_TTY_SESSION_BUFFER_CHARS = 1024 * 1024;
const DEFAULT_MAX_PIPE_SESSION_BUFFER_CHARS = 256 * 1024 * 1024;
const TERMINATE_RETRY_MS = 2_000;
const SHUTDOWN_STARTUP_GRACE_MS = 5_000;

export function createExecSessionManager(
	options: ExecSessionManagerOptions = {},
): ExecSessionManager {
	let nextSessionId = 1;
	const sessions = new Map<number, ExecSession>();
	const commandHistory = new Map<number, string>();
	const completedResults = new Map<
		number,
		{
			ownerSessionId: string | undefined;
			result: UnifiedExecResult;
		}
	>();
	const changeListeners = new Set<(reason: ExecSessionChangeReason) => void>();
	const exitListeners = new Set<(sessionId: number, command: string) => void>();
	const bridgeSessions = createBridgeSessionRuntime(options.bridgeBinaryPath);
	const shutdown = new AbortController();
	let shutdownPromise: Promise<void> | undefined;
	let baseEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
	const defaultExecYieldTimeMs =
		options.defaultExecYieldTimeMs ?? DEFAULT_EXEC_YIELD_TIME_MS;
	const defaultWriteYieldTimeMs =
		options.defaultWriteYieldTimeMs ?? DEFAULT_WRITE_YIELD_TIME_MS;
	const minNonInteractiveExecYieldTimeMs =
		normalizeMinNonInteractiveExecYieldTime(
			options.minNonInteractiveExecYieldTimeMs,
		);
	const minEmptyWriteYieldTimeMs = normalizeMinEmptyWriteYieldTime(
		options.minEmptyWriteYieldTimeMs,
	);
	const maxEmptyWriteYieldTimeMs = Math.max(
		minEmptyWriteYieldTimeMs,
		options.maxEmptyWriteYieldTimeMs ?? DEFAULT_MAX_EMPTY_WRITE_YIELD_TIME_MS,
	);
	const configuredMaxSessionBufferChars =
		options.maxSessionBufferChars === undefined
			? undefined
			: Math.max(1024, options.maxSessionBufferChars);

	function rememberCommand(sessionId: number, command: string): void {
		commandHistory.set(sessionId, command);
		if (commandHistory.size <= MAX_COMMAND_HISTORY) {
			return;
		}
		const oldest = commandHistory.keys().next().value;
		if (oldest !== undefined) {
			commandHistory.delete(oldest);
		}
	}

	function rememberCompletedResult(
		session: ExecSession,
		result: UnifiedExecResult,
	): void {
		const bounded = truncateToTail(
			result.output,
			MAX_COMPLETED_SESSION_OUTPUT_CHARS,
		);
		// A sliced tail can retain the entire process buffer in V8. Copy it for the replay cache.
		const output = Buffer.from(bounded.output, "utf16le").toString("utf16le");
		completedResults.set(session.id, {
			ownerSessionId: session.ownerSessionId,
			result: {
				...result,
				output:
					bounded.removed > 0
						? `[Earlier completed output omitted]\n${output}`
						: output,
				...(bounded.removed > 0 ? { truncated: true } : {}),
			},
		});
		if (completedResults.size <= MAX_COMPLETED_SESSION_HISTORY) return;
		const oldest = completedResults.keys().next().value;
		if (oldest !== undefined) completedResults.delete(oldest);
	}

	function replayCompletedResult(
		result: UnifiedExecResult,
		maxOutputTokens?: number,
	): UnifiedExecResult {
		const originalCharCount = !result.truncated
			? result.output.length
			: result.original_token_count === undefined
				? null
				: result.original_token_count * 4;
		return {
			...result,
			...truncateOutput(result.output, maxOutputTokens, originalCharCount),
		};
	}

	function finishResult(
		session: ExecSession,
		waitMs: number,
		maxOutputTokens?: number,
	): UnifiedExecResult {
		trimSessionBuffer(session);
		const completed =
			session.exitCode !== undefined && session.exitCode !== null;
		const replaySnapshot = completed
			? makeSnapshotResult(
					session,
					waitMs,
					MAX_COMPLETED_SESSION_OUTPUT_TOKENS,
					true,
				)
			: undefined;
		const result = makeExecResult(
			session,
			waitMs,
			maxOutputTokens,
			exposeSession,
			(sessionId) => sessions.delete(sessionId),
		);
		if (!replaySnapshot || sessions.has(session.id)) return result;
		rememberCompletedResult(session, {
			...replaySnapshot,
			chunk_id: result.chunk_id,
			wall_time_seconds: result.wall_time_seconds,
		});
		return result;
	}

	function notify(
		session: ExecSession,
		reason: ExecSessionChangeReason = "output",
	): void {
		session.updatedAt = Date.now();
		for (const listener of session.listeners) {
			listener();
		}
		if (session.exposed) notifyChanged(reason);
	}

	function notifyChanged(reason: ExecSessionChangeReason): void {
		for (const listener of changeListeners) {
			listener(reason);
		}
	}

	function finalizeSession(
		session: ExecSession,
		reason: ExecSessionChangeReason = "exit",
	): void {
		if (session.finalized) return;
		session.finalized = true;
		trimSessionBuffer(session);
		for (const listener of exitListeners) {
			listener(session.id, session.command);
		}
		notify(session, reason);
		if (session.abandoned || session.termination?.delivery === "silent") {
			sessions.delete(session.id);
		}
	}

	function pruneUncollectedFinalizedSessions(): void {
		const uncollected: ExecSession[] = [];
		for (const session of sessions.values()) {
			if (session.finalized && session.completionNotified) {
				uncollected.push(session);
			}
		}
		while (uncollected.length > MAX_COMPLETED_SESSION_HISTORY) {
			const oldest = uncollected.shift();
			if (!oldest) break;
			finishResult(oldest, 0, 2_000);
		}
	}

	function exposeSession(session: ExecSession): void {
		if (
			session.exposed ||
			(session.exitCode !== undefined && session.exitCode !== null)
		)
			return;
		session.exposed = true;
		notifyChanged("start");
	}

	function maxBufferCharsForSession(session: ExecSession): number {
		return (
			configuredMaxSessionBufferChars ??
			(session.tty
				? DEFAULT_MAX_TTY_SESSION_BUFFER_CHARS
				: DEFAULT_MAX_PIPE_SESSION_BUFFER_CHARS)
		);
	}

	function trimSessionBuffer(session: ExecSession): void {
		const maxSessionBufferChars = maxBufferCharsForSession(session);
		if (session.buffer.length <= maxSessionBufferChars) return;
		const bounded = truncateToTail(session.buffer, maxSessionBufferChars);
		session.buffer = bounded.output;
		session.bufferStartOffset += bounded.removed;
	}

	function appendOutput(session: ExecSession, text: string): void {
		if (text.length === 0) return;
		const output = session.tty ? text : normalizePipeOutput(text);
		session.buffer += output;
		session.outputVersion += 1;
		const maxSessionBufferChars = maxBufferCharsForSession(session);
		const trimThreshold =
			maxSessionBufferChars + Math.min(maxSessionBufferChars, 1024 * 1024);
		if (session.buffer.length > trimThreshold) {
			const bounded = truncateToTail(session.buffer, maxSessionBufferChars);
			session.buffer = bounded.output;
			session.bufferStartOffset += bounded.removed;
		}
		notify(session);
	}

	function setBaseEnv(env: NodeJS.ProcessEnv): void {
		baseEnv = { ...env };
	}

	function operationSignal(callerSignal?: AbortSignal): AbortSignal {
		return callerSignal
			? AbortSignal.any([callerSignal, shutdown.signal])
			: shutdown.signal;
	}

	function requestTermination(
		session: ExecSession,
		delivery: "report" | "silent",
	): Promise<ExecTerminationStatus> {
		if (session.termination) {
			if (delivery === "report") session.termination.delivery = delivery;
			return session.termination.request;
		}
		// Choose delivery before the bridge reply races with exit observation.
		session.terminating = true;
		const request = (session.started ? Promise.resolve() : session.startup)
			.then(() => {
				if (session.exitCode != null) return false;
				return bridgeSessions.terminate(session);
			})
			.then(
				(running) => {
					if (!running) {
						session.terminating = false;
						session.termination = undefined;
						notify(session, "terminate");
						return "already-exited";
					}
					setTimeout(() => {
						if (!shutdown.signal.aborted && session.exitCode == null)
							void bridgeSessions.terminate(session).catch(() => {});
					}, TERMINATE_RETRY_MS).unref?.();
					return "requested";
				},
				(error: unknown) => {
					session.terminating = false;
					session.termination = undefined;
					notify(session, "terminate");
					throw error;
				},
			);
		session.termination = { delivery, request };
		notify(session, "terminate");
		return request;
	}

	const bridgeHooks: BridgeSessionHooks = {
		isOwned: (session) =>
			!shutdown.signal.aborted && sessions.get(session.id) === session,
		onOutput: (session, text) => appendOutput(session, text),
		onExit: (session) => finalizeSession(session),
	};

	return {
		setBaseEnv,
		exec: async (input, cwd, callerSignal, onUpdate) => {
			const signal = operationSignal(callerSignal);
			signal.throwIfAborted();
			const requestedShell = input.shell ?? input.defaultShell;
			const shell = resolveShell(requestedShell);
			const workdir = resolveWorkdir(cwd, input.workdir);
			const execution = resolveExecution(
				requestedShell,
				input.cmd,
				input.env,
				baseEnv,
			);
			const session: ExecSession = bridgeSessions.create({
				id: nextSessionId++,
				input: {
					command: input.cmd,
					executionCommand: execution.command,
					executionEnv: execution.env,
					...(input.tty === undefined ? {} : { tty: input.tty }),
					...(input.login === undefined ? {} : { login: input.login }),
				},
				workdir,
				shell,
				hooks: bridgeHooks,
			});
			session.ownerSessionId = input.ownerSessionId;
			sessions.set(session.id, session);
			rememberCommand(session.id, session.command);
			const abortCleanup = registerAbortHandler(callerSignal, () => {
				if (session.exitCode == null)
					void requestTermination(session, "silent").catch(() => {});
			});

			try {
				onUpdate?.(
					makeSnapshotResult(session, 0, input.max_output_tokens, true),
				);
				const execYieldMs = clampExecYieldTime(
					input.yield_time_ms,
					defaultExecYieldTimeMs,
					session.interactive,
					minNonInteractiveExecYieldTimeMs,
					input.max_yield_time_ms,
				);
				const maxExecWaitMs = Math.max(
					execYieldMs,
					input.max_yield_time_ms ?? execYieldMs,
				);
				const waitedMs = await waitForExitOrInactivity(
					session,
					execYieldMs,
					maxExecWaitMs,
					signal,
					onUpdate
						? (elapsed) => {
								trimSessionBuffer(session);
								onUpdate(
									makeSnapshotResult(
										session,
										elapsed,
										input.max_output_tokens,
										true,
									),
								);
							}
						: undefined,
				);
				signal.throwIfAborted();
				await bridgeSessions.waitForStartup(session, signal);
				if (session.started) await bridgeSessions.poll(session, bridgeHooks, 0);
				signal.throwIfAborted();
				if (session.exitCode === undefined || session.exitCode === null)
					session.nextEmptyPollYieldMs = growEmptyPollYield(
						Math.max(execYieldMs, waitedMs),
						maxEmptyWriteYieldTimeMs,
					);
				return finishResult(session, waitedMs, input.max_output_tokens);
			} catch (error) {
				if (signal.aborted) {
					session.abandoned = true;
					if (session.finalized) sessions.delete(session.id);
				}
				throw error;
			} finally {
				abortCleanup();
			}
		},
		write: async (input, callerSignal, onUpdate) => {
			shutdown.signal.throwIfAborted();
			const signal = operationSignal(callerSignal);
			if (signal.aborted) {
				throw new Error("write_stdin aborted");
			}
			const session = sessions.get(input.session_id);
			if (!session) {
				const completed = completedResults.get(input.session_id)?.result;
				if (completed) {
					if ((input.chars ?? "").length > 0) {
						throw new Error(
							`Process id ${input.session_id} already exited with code ${completed.exit_code}; cannot write stdin`,
						);
					}
					return replayCompletedResult(completed, input.max_output_tokens);
				}
				throw new Error(`Unknown process id ${input.session_id}`);
			}
			const updateBaseline = session.bufferStartOffset + session.buffer.length;
			const chars = input.chars ?? "";
			const isEmptyPoll = chars.length === 0;
			if (!session.started) {
				await bridgeSessions.waitForStartup(session, signal);
			}
			if (!isEmptyPoll) {
				if (session.exitCode !== undefined && session.exitCode !== null) {
					throw new Error(
						`Process id ${input.session_id} already exited with code ${session.exitCode}; cannot write stdin`,
					);
				}
				if (!session.interactive) {
					throw new Error(
						`Stdin is closed for process session ${session.id}. To stop it, call write_stdin with session_id: ${session.id}, terminate: true. Start a new exec_command with tty: true only if you need input.`,
					);
				}
				await bridgeSessions.write(session, chars, signal);
				session.nextEmptyPollYieldMs = undefined;
			}
			onUpdate?.(
				makeSnapshotSince(session, 0, updateBaseline, input.max_output_tokens),
			);
			const requestedYieldMs = clampWriteYieldTime(
				input.yield_time_ms,
				defaultWriteYieldTimeMs,
				isEmptyPoll,
				minEmptyWriteYieldTimeMs,
				maxEmptyWriteYieldTimeMs,
			);
			const effectiveYieldMs = isEmptyPoll
				? Math.max(requestedYieldMs, session.nextEmptyPollYieldMs ?? 0)
				: requestedYieldMs;
			const waitedMs =
				session.exitCode === undefined
					? await waitForExitOrInactivity(
							session,
							effectiveYieldMs,
							effectiveYieldMs,
							signal,
							onUpdate
								? (elapsedMs) => {
										trimSessionBuffer(session);
										onUpdate(
											makeSnapshotSince(
												session,
												elapsedMs,
												updateBaseline,
												input.max_output_tokens,
											),
										);
									}
								: undefined,
						)
					: 0;
			await bridgeSessions.waitForStartup(session, signal);
			if (session.started) await bridgeSessions.poll(session, bridgeHooks, 0);
			shutdown.signal.throwIfAborted();
			if (
				isEmptyPoll &&
				(session.exitCode === undefined || session.exitCode === null)
			)
				session.nextEmptyPollYieldMs = growEmptyPollYield(
					effectiveYieldMs,
					maxEmptyWriteYieldTimeMs,
				);
			return finishResult(session, waitedMs, input.max_output_tokens);
		},
		getSessionCommand: (sessionId) =>
			sessions.get(sessionId)?.command ?? commandHistory.get(sessionId),
		listSessions: (maxOutputChars) => {
			const snapshotsById = new Map<number, ExecSessionSnapshot>();
			for (const session of sessions.values()) {
				if (!session.exposed) continue;
				if (session.exitCode !== undefined && session.exitCode !== null)
					continue;
				trimSessionBuffer(session);
				snapshotsById.set(session.id, snapshotSession(session, maxOutputChars));
			}
			return Array.from(snapshotsById.values()).sort((a, b) => a.id - b.id);
		},
		backgroundSessions: (ownerSessionId) =>
			[...sessions.values()]
				.filter(
					(session) =>
						session.exposed &&
						session.termination?.delivery !== "silent" &&
						session.ownerSessionId === ownerSessionId,
				)
				.map((session) => snapshotSession(session, 0)),
		runningBackgroundCounts: () => {
			const counts = new Map<string, number>();
			for (const session of sessions.values()) {
				if (
					!session.exposed ||
					session.termination?.delivery === "silent" ||
					session.exitCode != null ||
					!session.ownerSessionId
				)
					continue;
				counts.set(
					session.ownerSessionId,
					(counts.get(session.ownerSessionId) ?? 0) + 1,
				);
			}
			return counts;
		},
		pendingCompletions: (ownerSessionId) =>
			[...sessions.values()]
				.filter(
					(session) =>
						session.exposed &&
						session.termination?.delivery !== "silent" &&
						session.ownerSessionId === ownerSessionId &&
						!session.completionNotified &&
						session.exitCode !== undefined &&
						session.exitCode !== null,
				)
				.slice(0, 4)
				.map((session) => {
					trimSessionBuffer(session);
					return {
						id: session.id,
						command: session.command,
						result: makeSnapshotResult(session, 0, 2_000, true),
					};
				}),
		acknowledgeCompletions: (completions) => {
			for (const { id, result } of completions) {
				const session = sessions.get(id);
				if (!session || session.completionNotified) continue;
				// Keep truncated unread output available for explicit collection.
				if (result.truncated) {
					session.completionNotified = true;
					pruneUncollectedFinalizedSessions();
				} else finishResult(session, 0, 2_000);
			}
		},
		terminateSession: (sessionId) => {
			const session = sessions.get(sessionId);
			if (!session || session.exitCode != null || session.terminating)
				return false;
			void requestTermination(session, "silent").catch(() => {});
			return true;
		},
		terminateOwnedSession: async (sessionId, ownerSessionId) => {
			shutdown.signal.throwIfAborted();
			const session = sessions.get(sessionId);
			if (session?.exposed && session.ownerSessionId === ownerSessionId) {
				if (session.exitCode != null) return "already-exited";
				return requestTermination(session, "report");
			}
			const completed = completedResults.get(sessionId);
			if (completed && completed.ownerSessionId === ownerSessionId)
				return "already-exited";
			throw new Error(`Unknown process id ${sessionId} in this conversation`);
		},
		onSessionChange: (listener) => {
			changeListeners.add(listener);
			return () => changeListeners.delete(listener);
		},
		onSessionExit: (listener) => {
			exitListeners.add(listener);
			return () => exitListeners.delete(listener);
		},
		shutdown: () =>
			(shutdownPromise ??= (async () => {
				shutdown.abort(new Error("exec manager is shut down"));
				try {
					// Native shutdown drains running processes, not pending spawns.
					const starting = Array.from(sessions.values())
						.filter((session) => !session.started && !session.finalized)
						.map((session) => session.startup);
					if (starting.length) {
						let timer: NodeJS.Timeout;
						const deadline = new Promise<void>((resolve) => {
							timer = setTimeout(resolve, SHUTDOWN_STARTUP_GRACE_MS);
						});
						await Promise.race([
							Promise.allSettled(starting),
							deadline,
						]).finally(() => clearTimeout(timer));
					}
					await bridgeSessions.shutdown();
				} finally {
					const hadSessions = sessions.size > 0;
					sessions.clear();
					commandHistory.clear();
					completedResults.clear();
					if (hadSessions) notifyChanged("exit");
				}
			})()),
	};
}

function growEmptyPollYield(currentMs: number, maximumMs: number): number {
	return Math.min(maximumMs, currentMs * 2);
}
