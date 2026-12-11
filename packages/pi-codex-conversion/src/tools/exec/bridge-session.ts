import { StringDecoder } from "node:string_decoder";
import { getCodexShellArgs } from "../../adapter/prompt/runtime-shell.ts";
import {
	bridgeReadResponseValidator,
	bridgeTerminateResponseValidator,
	bridgeWriteResponseValidator,
	chunkToBytes,
	createExecBridgeClient,
} from "./bridge-client.ts";

export interface BridgeExecInput {
	command: string;
	executionCommand: string;
	executionEnv: NodeJS.ProcessEnv;
	tty?: boolean | undefined;
	login?: boolean | undefined;
}

export interface BridgeExecSession {
	id: number;
	processId: string;
	startup: Promise<void>;
	started: boolean;
	tty: boolean;
	command: string;
	buffer: string;
	bufferStartOffset: number;
	emittedOffset: number;
	outputVersion: number;
	exitCode: number | null | undefined;
	listeners: Set<() => void>;
	interactive: boolean;
	nextEmptyPollYieldMs?: number | undefined;
	lastSeq: number;
	startedAt: number;
	updatedAt: number;
	finalized: boolean;
	exposed: boolean;
	terminating: boolean;
	outputDecoders: Record<"stdout" | "stderr" | "pty", StringDecoder>;
	outputDecodersFlushed: boolean;
}

export interface BridgeSessionHooks {
	isOwned(session: BridgeExecSession): boolean;
	onOutput(session: BridgeExecSession, text: string): void;
	onExit(session: BridgeExecSession): void;
}

export interface BridgeSessionRuntime {
	create(args: {
		id: number;
		input: BridgeExecInput;
		workdir: string;
		shell: string;
		signal?: AbortSignal | undefined;
		hooks: BridgeSessionHooks;
	}): BridgeExecSession;
	poll(
		session: BridgeExecSession,
		hooks: BridgeSessionHooks,
		waitMs?: number,
		maxBytes?: number,
	): Promise<void>;
	waitForStartup(
		session: BridgeExecSession,
		signal?: AbortSignal,
	): Promise<void>;
	write(session: BridgeExecSession, chars: string): Promise<void>;
	terminate(session: BridgeExecSession): Promise<boolean>;
	shutdown(): Promise<void>;
}

export function createBridgeSessionRuntime(
	binaryPath?: () => string | undefined,
): BridgeSessionRuntime {
	const bridge = createExecBridgeClient(binaryPath);
	let pollQueue = Promise.resolve();
	const sessionPollQueues = new WeakMap<BridgeExecSession, Promise<void>>();

	function setClosedExitCode(
		session: BridgeExecSession,
		code: number | null | undefined,
		signal?: string | null,
	): void {
		if (session.exitCode !== undefined && session.exitCode !== null) return;
		session.exitCode =
			code ??
			(signal ? 128 + signalNumber(signal) : session.terminating ? 143 : 1);
	}

	async function poll(
		session: BridgeExecSession,
		hooks: BridgeSessionHooks,
		waitMs = 0,
		maxBytes?: number,
	): Promise<void> {
		const previous = sessionPollQueues.get(session) ?? Promise.resolve();
		let release!: () => void;
		const current = new Promise<void>((resolve) => {
			release = resolve;
		});
		sessionPollQueues.set(session, current);
		await previous;
		try {
			if (!hooks.isOwned(session) || session.finalized) return;
			const response = await bridge.request(
				{
					op: "read",
					process_id: session.processId,
					after_seq: session.lastSeq,
					max_bytes: maxBytes,
					wait_ms: waitMs,
				},
				bridgeReadResponseValidator,
			);
			for (const chunk of response.chunks) {
				if (chunk.seq <= session.lastSeq) continue;
				hooks.onOutput(
					session,
					session.outputDecoders[chunk.stream].write(chunkToBytes(chunk.chunk)),
				);
				session.lastSeq = chunk.seq;
			}
			session.lastSeq = Math.max(session.lastSeq, response.nextSeq - 1);
			if (response.closed) {
				if (!session.outputDecodersFlushed) {
					session.outputDecodersFlushed = true;
					for (const decoder of Object.values(session.outputDecoders))
						hooks.onOutput(session, decoder.end());
				}
				setClosedExitCode(session, response.exitCode);
				hooks.onExit(session);
			}
		} finally {
			release();
		}
	}

	async function pollBackground(
		session: BridgeExecSession,
		hooks: BridgeSessionHooks,
	): Promise<void> {
		const previous = pollQueue;
		let release!: () => void;
		pollQueue = new Promise<void>((resolve) => {
			release = resolve;
		});
		await previous;
		try {
			await poll(session, hooks, 250);
		} finally {
			release();
		}
	}

	async function pollLoop(
		session: BridgeExecSession,
		hooks: BridgeSessionHooks,
	): Promise<void> {
		while (
			hooks.isOwned(session) &&
			(session.exitCode === undefined || session.exitCode === null)
		) {
			try {
				await pollBackground(session, hooks);
			} catch (error) {
				hooks.onOutput(
					session,
					`${error instanceof Error ? error.message : String(error)}\n`,
				);
				session.exitCode = 1;
				hooks.onExit(session);
				return;
			}
		}
	}

	function create(
		args: Parameters<BridgeSessionRuntime["create"]>[0],
	): BridgeExecSession {
		const { id, input, workdir, shell, signal, hooks } = args;
		const session: BridgeExecSession = {
			id,
			processId: `pi-${id}`,
			startup: Promise.resolve(),
			started: false,
			tty: Boolean(input.tty),
			command: input.command,
			buffer: "",
			bufferStartOffset: 0,
			emittedOffset: 0,
			outputVersion: 0,
			exitCode: undefined,
			listeners: new Set(),
			interactive: Boolean(input.tty),
			lastSeq: 0,
			startedAt: Date.now(),
			updatedAt: Date.now(),
			finalized: false,
			exposed: false,
			terminating: false,
			outputDecoders: {
				stdout: new StringDecoder("utf8"),
				stderr: new StringDecoder("utf8"),
				pty: new StringDecoder("utf8"),
			},
			outputDecodersFlushed: false,
		};
		session.startup = (async () => {
			try {
				const shellArgs = getCodexShellArgs(
					shell,
					input.executionCommand,
					input.login ?? true,
				);
				await bridge.request({
					op: "exec",
					process_id: session.processId,
					argv: [shell, ...shellArgs],
					cwd: workdir,
					env: input.executionEnv,
					tty: Boolean(input.tty),
					pipe_stdin: Boolean(input.tty),
					arg0: null,
				});
				session.started = true;
				if (signal?.aborted && !session.terminating) {
					session.terminating = true;
					await bridge.request(
						{
							op: "terminate",
							process_id: session.processId,
						},
						bridgeTerminateResponseValidator,
					);
				}
				void pollLoop(session, hooks);
			} catch (error) {
				hooks.onOutput(
					session,
					`${error instanceof Error ? error.message : String(error)}\n`,
				);
				session.exitCode = 1;
				hooks.onExit(session);
			}
		})();
		return session;
	}

	async function waitForStartup(
		session: BridgeExecSession,
		signal?: AbortSignal,
	): Promise<void> {
		if (!signal) return session.startup;
		if (signal.aborted) throw new Error("exec_command aborted");
		let removeAbortListener = () => {};
		const aborted = new Promise<never>((_, reject) => {
			const onAbort = () => reject(new Error("exec_command aborted"));
			signal.addEventListener("abort", onAbort, { once: true });
			removeAbortListener = () => signal.removeEventListener("abort", onAbort);
		});
		try {
			await Promise.race([session.startup, aborted]);
		} finally {
			removeAbortListener();
		}
	}

	return {
		create,
		poll,
		waitForStartup,
		write: async (session, chars) => {
			const response = await bridge.request(
				{
					op: "write",
					process_id: session.processId,
					chunk: Array.from(Buffer.from(chars, "utf8")),
				},
				bridgeWriteResponseValidator,
			);
			if (response.status !== "accepted") {
				throw new Error(
					`Cannot write stdin to process session ${session.id} (${response.status})`,
				);
			}
		},
		terminate: async (session) => {
			const { running } = await bridge.request(
				{
					op: "terminate",
					process_id: session.processId,
				},
				bridgeTerminateResponseValidator,
			);
			return running;
		},
		shutdown: () => bridge.shutdown(),
	};
}

function signalNumber(signal: string): number {
	if (signal === "SIGTERM") return 15;
	if (signal === "SIGKILL") return 9;
	if (signal === "SIGINT") return 2;
	const numericSignal = /^SIG(\d+)$/.exec(signal)?.[1];
	return numericSignal ? Number.parseInt(numericSignal, 10) : 1;
}
