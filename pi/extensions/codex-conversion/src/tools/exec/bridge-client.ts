import {
	spawn,
	spawnSync,
	type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import {
	arr,
	bool,
	compile,
	int,
	nullable,
	obj,
	oneOf,
	opt,
	str,
	unknown,
	type Static,
} from "@earendil-works/pi-schema";
import { formatNativeBinaryError } from "../../native-binary-error.ts";
import { getBundledToolBinaryPath } from "../native/binary.ts";

const sequence = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const bridgeCorrelationSchema = obj({ request_id: sequence }, { open: true });
const bridgeEnvelopeSchema = obj(
	{
		request_id: sequence,
		ok: bool(),
		result: opt(unknown()),
		error: opt(nullable(str())),
	},
	{ open: true },
);
const bridgeReadResponseSchema = obj(
	{
		chunks: arr(
			obj(
				{
					seq: sequence,
					stream: oneOf(["stdout", "stderr", "pty"] as const),
					chunk: str(),
				},
				{ open: true },
			),
		),
		nextSeq: sequence,
		exited: bool(),
		closed: bool(),
		exitCode: opt(nullable(int())),
		failure: opt(nullable(str())),
	},
	{ open: true },
);

export const bridgeCorrelationValidator = compile(bridgeCorrelationSchema);
export const bridgeEnvelopeValidator = compile(bridgeEnvelopeSchema);
export const bridgeReadResponseValidator = compile(bridgeReadResponseSchema);
export const bridgeWriteResponseValidator = compile(
	obj({ status: str() }, { open: true }),
);
export const bridgeTerminateResponseValidator = compile(
	obj({ running: bool() }, { open: true }),
);
type BridgeResponse = Static<typeof bridgeEnvelopeSchema>;
export type BridgeReadResponse = Static<typeof bridgeReadResponseSchema>;

export interface SchemaValidator<T> {
	check(value: unknown): value is T;
}

export interface ExecBridgeClient {
	request<T>(
		request: Record<string, unknown>,
		validator: SchemaValidator<T>,
	): Promise<T>;
	request(request: Record<string, unknown>): Promise<unknown>;
	shutdown(): Promise<void>;
}

const MAX_BRIDGE_STDERR_CHARS = 16_000;
const BRIDGE_SHUTDOWN_TIMEOUT_MS = 5_000;
const MALFORMED_RESPONSE =
	"Shell execution returned a malformed protocol response";
function appendBoundedText(current: string, next: string): string {
	const combined = `${current}${next}`;
	return combined.length > MAX_BRIDGE_STDERR_CHARS
		? combined.slice(-MAX_BRIDGE_STDERR_CHARS)
		: combined;
}

function formatExecBridgeExitError(
	stderr: string,
	code?: number | null | undefined,
	signal?: NodeJS.Signals | null | undefined,
): string {
	const detail = stderr.trim();
	const status =
		typeof code === "number"
			? `code ${code}`
			: signal
				? `signal ${signal}`
				: undefined;
	const prefix = status
		? `Shell execution exited (${status})`
		: "Shell execution exited";
	const message = detail ? `${prefix}: ${detail}` : prefix;
	return formatNativeBinaryError("Shell execution", message);
}

function formatExecBridgeWriteError(
	error: Error,
	stderr: string,
	startupWriteFailure: boolean,
): string {
	const detail = stderr.trim();
	return formatNativeBinaryError(
		"Shell execution",
		detail ? `${error.message}: ${detail}` : error,
		{ startupWriteFailure },
	);
}

export function createExecBridgeClient(
	binaryPath: () => string | undefined = () =>
		getBundledToolBinaryPath("exec_bridge"),
): ExecBridgeClient {
	let bridge: ChildProcessWithoutNullStreams | undefined;
	let nextBridgeRequestId = 1;
	const pendingBridgeRequests = new Map<
		number,
		{ resolve: (value: BridgeResponse) => void; reject: (error: Error) => void }
	>();
	let bridgeLineParts: string[] = [];
	let bridgeStderr = "";
	let bridgeStdoutDecoder = new StringDecoder("utf8");
	let bridgeStderrDecoder = new StringDecoder("utf8");
	let bridgeClosing = false;
	let bridgeResponded = false;
	let bridgeShutdownPromise: Promise<void> | undefined;
	let bridgeClosed = false;

	function rejectPending(error: Error): void {
		for (const pending of pendingBridgeRequests.values()) pending.reject(error);
		pendingBridgeRequests.clear();
	}

	function processBridgeLine(rawLine: string): void {
		const line = rawLine.trim();
		if (!line) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			return;
		}
		if (!bridgeCorrelationValidator.check(parsed)) return;
		const pending = pendingBridgeRequests.get(parsed.request_id);
		if (!pending) return;
		pendingBridgeRequests.delete(parsed.request_id);
		bridgeResponded = true;
		if (!bridgeEnvelopeValidator.check(parsed)) {
			pending.reject(new Error(MALFORMED_RESPONSE));
			return;
		}
		pending.resolve(parsed);
	}

	function handleStdout(data: Buffer): void {
		const chunk = bridgeStdoutDecoder.write(data);
		if (chunk.length === 0) return;
		let start = 0;
		let newline = chunk.indexOf("\n", start);
		if (newline === -1) {
			bridgeLineParts.push(chunk);
			return;
		}
		while (newline !== -1) {
			const segment = chunk.slice(start, newline);
			const line =
				bridgeLineParts.length > 0
					? `${bridgeLineParts.join("")}${segment}`
					: segment;
			if (bridgeLineParts.length > 0) bridgeLineParts = [];
			processBridgeLine(line);
			start = newline + 1;
			newline = chunk.indexOf("\n", start);
		}
		if (start < chunk.length) {
			bridgeLineParts.push(chunk.slice(start));
		}
	}

	function getBridge(): ChildProcessWithoutNullStreams {
		if (bridgeClosed) throw new Error("Shell execution is shut down");
		if (bridge && !bridge.killed) return bridge;
		const binary = binaryPath();
		if (!binary)
			throw new Error(
				`Shell execution is unavailable on ${process.platform}-${process.arch}. Ask the user to repair the installation.`,
			);
		bridgeClosing = false;
		bridgeLineParts = [];
		bridgeStderr = "";
		bridgeResponded = false;
		bridgeStdoutDecoder = new StringDecoder("utf8");
		bridgeStderrDecoder = new StringDecoder("utf8");
		bridge = spawn(binary, [], { stdio: "pipe", env: process.env });
		bridge.stdout.on("data", handleStdout);
		bridge.stderr.on("data", (data: Buffer) => {
			bridgeStderr = appendBoundedText(
				bridgeStderr,
				bridgeStderrDecoder.write(data),
			);
		});
		bridge.stdin.on("error", (error: Error) => {
			rejectPending(
				new Error(
					formatExecBridgeWriteError(error, bridgeStderr, !bridgeResponded),
				),
			);
		});
		bridge.on("close", (code, signal) => {
			const trailing = bridgeStdoutDecoder.end();
			if (trailing.length > 0) bridgeLineParts.push(trailing);
			if (bridgeLineParts.length > 0) {
				const remaining = bridgeLineParts.join("");
				bridgeLineParts = [];
				for (const line of remaining.split("\n")) {
					if (line.trim()) processBridgeLine(line);
				}
			}
			bridgeStderr = appendBoundedText(bridgeStderr, bridgeStderrDecoder.end());
			rejectPending(
				new Error(
					bridgeClosing
						? "Shell execution closed"
						: formatExecBridgeExitError(bridgeStderr, code, signal),
				),
			);
			bridge = undefined;
			bridgeLineParts = [];
			bridgeStderr = "";
		});
		bridge.on("error", (error) =>
			rejectPending(
				new Error(
					formatNativeBinaryError("Shell execution", error, {
						binaryPath: binary,
					}),
				),
			),
		);
		return bridge;
	}

	async function sendRequest<T>(
		value: Record<string, unknown>,
		validator?: SchemaValidator<T>,
		existingChild?: ChildProcessWithoutNullStreams,
	): Promise<unknown> {
		const requestId = nextBridgeRequestId++;
		const child = existingChild ?? getBridge();
		const response = await new Promise<BridgeResponse>((resolve, reject) => {
			pendingBridgeRequests.set(requestId, { resolve, reject });
			child.stdin.write(
				`${JSON.stringify({ ...value, request_id: requestId })}\n`,
				(error) => {
					if (!error) return;
					pendingBridgeRequests.delete(requestId);
					reject(
						new Error(
							formatExecBridgeWriteError(error, bridgeStderr, !bridgeResponded),
						),
					);
				},
			);
		});
		if (!response.ok)
			throw new Error(response.error ?? "Shell execution request failed");
		if (!validator) return response.result;
		if (!validator.check(response.result)) throw new Error(MALFORMED_RESPONSE);
		return response.result;
	}

	function request<T>(
		value: Record<string, unknown>,
		validator: SchemaValidator<T>,
	): Promise<T>;
	function request(value: Record<string, unknown>): Promise<unknown>;
	async function request<T>(
		value: Record<string, unknown>,
		validator?: SchemaValidator<T>,
	): Promise<unknown> {
		if (bridgeClosed) throw new Error("Shell execution is shut down");
		return sendRequest(value, validator);
	}

	async function shutdownBridge(): Promise<void> {
		bridgeClosed = true;
		const child = bridge;
		if (!child || child.exitCode !== null || child.signalCode !== null) return;
		const deadline = performance.now() + BRIDGE_SHUTDOWN_TIMEOUT_MS;
		const shutdownRequest = sendRequest({ op: "shutdown" }, undefined, child);
		bridgeClosing = true;
		try {
			await withTimeout(
				shutdownRequest,
				remainingMs(deadline),
				"exec_bridge shutdown timed out",
			);
			await waitForBridgeClose(child, remainingMs(deadline));
		} catch (error) {
			if (child.exitCode === null && child.signalCode === null)
				killBridgeProcessTree(child);
			throw error;
		}
	}

	return {
		request,
		shutdown: () => (bridgeShutdownPromise ??= shutdownBridge()),
	};
}

function killBridgeProcessTree(child: ChildProcessWithoutNullStreams): void {
	const pid = child.pid;
	if (pid && process.platform === "win32") {
		spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], {
			stdio: "ignore",
			timeout: 2_000,
			windowsHide: true,
		});
	} else if (pid) {
		killUnixDescendants(pid);
	}
	if (child.exitCode === null && child.signalCode === null)
		child.kill("SIGKILL");
}

function killUnixDescendants(rootPid: number): void {
	const result = spawnSync("ps", ["-axo", "pid=,ppid=,pgid="], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
		timeout: 2_000,
	});
	if (result.status !== 0 || typeof result.stdout !== "string") return;
	const processes = result.stdout.split("\n").flatMap((line) => {
		const [pid, parentPid, processGroupId] = line
			.trim()
			.split(/\s+/)
			.map(Number);
		return pid && parentPid !== undefined && processGroupId
			? [{ pid, parentPid, processGroupId }]
			: [];
	});
	const descendants = new Set([rootPid]);
	for (;;) {
		let changed = false;
		for (const entry of processes) {
			if (!descendants.has(entry.parentPid) || descendants.has(entry.pid))
				continue;
			descendants.add(entry.pid);
			changed = true;
		}
		if (!changed) break;
	}
	const ownProcessGroup = processes.find(
		(entry) => entry.pid === process.pid,
	)?.processGroupId;
	const groups = new Set(
		processes
			.filter((entry) => entry.pid !== rootPid && descendants.has(entry.pid))
			.map((entry) => entry.processGroupId)
			.filter((processGroupId) => processGroupId !== ownProcessGroup),
	);
	for (const processGroupId of groups) {
		try {
			process.kill(-processGroupId, "SIGKILL");
		} catch {}
	}
	for (const pid of descendants) {
		if (pid === rootPid) continue;
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}
}

function remainingMs(deadline: number): number {
	return Math.max(0, deadline - performance.now());
}

function withTimeout<T>(
	promise: Promise<T>,
	timeoutMs: number,
	message: string,
): Promise<T> {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		promise,
		new Promise<never>((_resolve, reject) => {
			timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
		}),
	]).finally(() => {
		if (timeout) clearTimeout(timeout);
	});
}

function waitForBridgeClose(
	child: ChildProcessWithoutNullStreams,
	timeoutMs: number,
): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null)
		return Promise.resolve();
	return withTimeout(
		new Promise<void>((resolve) => child.once("close", () => resolve())),
		timeoutMs,
		"exec_bridge did not exit after shutdown",
	);
}

export function chunkToBytes(chunk: string): Buffer {
	return Buffer.from(chunk, "base64");
}
