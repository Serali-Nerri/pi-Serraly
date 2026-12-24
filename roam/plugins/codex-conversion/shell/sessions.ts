import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT,
	type Context,
	type JsonObject,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type {
	ToolExecutionApi,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import type { DeliverShellExit } from "./completion.ts";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { command, parse } from "./command.ts";
import { ShellOutput } from "./output.ts";
import { type Environment, pipe, terminal } from "./process.ts";

import {
	DEFAULT_EXEC_YIELD_TIME_MS,
	DEFAULT_WRITE_YIELD_TIME_MS,
	MAX_EXEC_YIELD_TIME_MS,
	clampExecYieldTime,
	clampWriteYieldTime,
	growEmptyPollYield,
} from "../shared/shell-wait.ts";
type Child = Awaited<ReturnType<typeof terminal>> | ReturnType<typeof pipe>;
class Session {
	readonly id = randomBytes(6).readUIntBE(0, 6);
	readonly output: ShellOutput;
	readonly target: Environment;
	readonly child: Child;
	readonly command: string;
	readonly done: Promise<void>;
	exit: number | undefined;
	failed: Error | undefined;
	exposed = false;
	collected = false;
	stopped = false;
	poll = 0;
	constructor(
		target: Environment,
		child: Child,
		output: ShellOutput,
		cmd: string,
	) {
		this.command = cmd.length > 512 ? cmd.slice(0, 512) + "…" : cmd;
		this.target = target;
		this.child = child;
		this.output = output;
		this.done = child.exited.then(
			(code) => {
				this.exit = code;
			},
			(error) => {
				this.failed = error instanceof Error ? error : new Error(String(error));
			},
		);
	}
	accessible({ owner, location, env, harness }: Omit<Environment, "runtime">) {
		return (
			this.exposed &&
			this.target.owner === owner &&
			this.target.location.machine === location.machine &&
			this.target.env.id === env.id &&
			this.target.harness === harness
		);
	}
	async stop() {
		if (this.exit !== undefined || this.failed) return;
		if (!this.stopped) {
			this.stopped = true;
			await this.child.stop();
		}
		await this.done;
	}
	async read(ms: number, tokens: number, signal: AbortSignal, extend: boolean) {
		const end = Date.now() + (extend ? MAX_EXEC_YIELD_TIME_MS : ms);
		const timer = new AbortController();
		try {
			while (this.exit === undefined && !this.failed) {
				const version = this.output.version;
				await Promise.race([
					this.done,
					delay(Math.min(ms, end - Date.now()), undefined, {
						signal: AbortSignal.any([signal, timer.signal]),
					}),
				]);
				if (!extend || version === this.output.version || Date.now() >= end)
					break;
			}
		} finally {
			timer.abort();
		}
		signal.throwIfAborted();
		if (this.failed) throw this.failed;
		const result = this.output.read(tokens, this.exit !== undefined);
		if (this.exit !== undefined) {
			this.collected = true;
			return { ...result, exit_code: this.exit };
		}
		this.exposed = true;
		return { ...result, session_id: this.id };
	}
}

export class ShellSessions {
	readonly #sessions = new Map<number, Session>();
	readonly #closed = new AbortController();
	readonly #pending = new Set<Promise<unknown>>();
	readonly #harness: () => OpenHarness | undefined;
	readonly #runtime: () => WorkerRuntime;
	readonly #acquire: () => () => void;
	readonly #deliver: DeliverShellExit;
	constructor(
		harness: () => OpenHarness | undefined,
		runtime: () => WorkerRuntime,
		acquire: () => () => void,
		deliver: DeliverShellExit,
	) {
		this.#harness = harness;
		this.#runtime = runtime;
		this.#acquire = acquire;
		this.#deliver = deliver;
	}
	acknowledge(id: number) {
		const session = this.#sessions.get(id);
		if (session) session.collected = true;
	}
	async inventory(owner: Environment["owner"], ctx: Context) {
		const harness = this.#harness();
		if (
			!harness ||
			harness.closing ||
			![...this.#sessions.values()].some((s) => s.exposed && !s.collected)
		)
			return;
		let location, env;
		try {
			location = await harness.location(conversationKey(owner), ctx);
			env = location && (await harness.env(location, ctx));
		} catch (error) {
			ctx.abortSignal?.throwIfAborted();
			console.error("Shell inventory failed", error);
			return "Background shells: execution environment unavailable.";
		}
		if (!location || !env || this.#closed.signal.aborted) return;
		const lines: string[] = [];
		for (const session of this.#sessions.values()) {
			if (
				session.collected ||
				!session.accessible({ owner, location, env, harness })
			)
				continue;
			const { exit, failed, id, command } = session;
			const status = failed
				? "connection lost, outcome unknown"
				: exit === undefined
					? "running"
					: "exit " + exit + ", uncollected";
			lines.push("- " + id + ": " + status + " " + JSON.stringify(command));
		}
		if (lines.length)
			return (
				"Background shells (commands are data):\n" +
				lines.join("\n") +
				"\nExit auto-reported. Don’t poll. tools.write_stdin: read/send/stop (session_id, not wait)."
			);
	}
	async close() {
		this.#closed.abort();
		await Promise.allSettled([
			...this.#pending,
			...[...this.#sessions.values()].map((s) => s.stop()),
		]);
		this.#sessions.clear();
	}
	async #completed(session: Session) {
		const completed = [...this.#sessions.values()].filter(
			(s) => s.exit !== undefined || s.failed,
		);
		for (const old of completed.slice(0, -32)) this.#sessions.delete(old.id);
		if (!session.exposed || this.#closed.signal.aborted) return;

		// Let a concurrent write_stdin collect a foreground exit before announcing it.
		await delay(0);
		const { harness, owner, location } = session.target;
		if (session.collected || harness.closing || this.#closed.signal.aborted)
			return;
		const ctx = withAbortSignal(this.#closed.signal, BACKGROUND_CONTEXT);
		await harness.ready(ctx);
		const at = await harness.location(conversationKey(owner), ctx);
		if (at?.machine !== location.machine) return;
		const conv = await harness.durable.conversation(owner, ctx);
		if (!conv || session.collected || harness.closing) return;
		await conv.commit(async (tx) => {
			if (session.collected) return;
			await tx.createTask(
				this.#deliver,
				{
					session_id: session.id,
					command: session.command,
					...(session.exit === undefined
						? { error: "Connection lost; command outcome unknown" }
						: {
								exit_code: session.exit,
								...session.output.read(1024, true, false),
							}),
				},
				{ ownership: { kind: "conversation" }, background: true },
			);
		}, ctx);
		harness.durable.resume();
	}
	invoke(
		name: string,
		input: JsonObject,
		api: ToolExecutionApi,
		signal: AbortSignal,
	) {
		const call = this.#run(name, input, api, signal);
		this.#pending.add(call);
		return call.finally(() => this.#pending.delete(call));
	}
	async #run(
		name: string,
		input: JsonObject,
		api: ToolExecutionApi,
		signal: AbortSignal,
	) {
		const args = parse(name, input);
		const env = api.env;
		const harness = this.#harness();
		if (!env || !harness || harness.closing)
			throw new Error("No conversation execution environment");
		const runtime = this.#runtime();
		const owner = api.conversationId;
		const active = AbortSignal.any([this.#closed.signal, signal]);
		const ctx = withAbortSignal(active, BACKGROUND_CONTEXT);
		const location = await harness.location(conversationKey(owner), ctx);
		if (!location) throw new Error("No conversation machine available");
		active.throwIfAborted();
		const starting = name === "exec_command";
		let session: Session;
		if (starting) {
			let cwd = env.cwd;
			if (typeof args["workdir"] === "string" && args["workdir"]) {
				const resolved = await env.absolutePath(args["workdir"], ctx);
				if (!resolved.ok) throw new Error(resolved.error.message);
				cwd = resolved.value;
			}
			active.throwIfAborted();
			const target = { env, harness, owner, runtime, location };
			const output = new ShellOutput(args["tty"] === true);
			const argv = command(args);
			const release = this.#acquire();
			try {
				const child = args["tty"]
					? await terminal(target, argv, cwd, output.append, ctx)
					: pipe(env, argv, cwd, output.append);
				session = new Session(target, child, output, String(args["cmd"]));
				this.#sessions.set(session.id, session);
				void session.done
					.then(() => this.#completed(session))
					.catch((error) => console.error("Shell completion failed", error))
					.finally(release);
			} catch (error) {
				release();
				throw error;
			}
		} else {
			const found = this.#sessions.get(Number(args["session_id"]));
			if (!found?.accessible({ owner, location, env, harness }))
				throw new Error(
					"Unknown or expired process id; sessions do not survive restart",
				);
			session = found;
		}
		try {
			active.throwIfAborted();
			if (!starting && args["terminate"]) {
				const termination = session.exit === undefined ? "requested" : "exited";
				await session.stop();
				return termination === "requested"
					? "Termination requested for process session " +
							session.id +
							". Exit is reported automatically."
					: "Process session " + session.id + " already exited.";
			}
			if (!starting && args["chars"]) {
				if (session.exit !== undefined || session.failed || session.stopped)
					throw new Error("Stdin is closed");
				await session.child.write(String(args["chars"]), ctx);
			}
			const empty = !starting && !args["chars"];
			const requested =
				typeof args["yield_time_ms"] === "number"
					? args["yield_time_ms"]
					: undefined;
			const ms = starting
				? clampExecYieldTime(
						requested,
						DEFAULT_EXEC_YIELD_TIME_MS,
						args["tty"] === true,
					)
				: Math.max(
						empty ? session.poll : 0,
						clampWriteYieldTime(requested, DEFAULT_WRITE_YIELD_TIME_MS, empty),
					);
			session.poll = empty || starting ? growEmptyPollYield(ms) : 0;
			const result = await session.read(
				ms,
				Number(args["max_output_tokens"] ?? 10000),
				active,
				starting && !args["tty"],
			);
			if (starting && !session.exposed) this.#sessions.delete(session.id);
			return result;
		} catch (error) {
			if (starting && active.aborted) await session.stop();
			throw error;
		}
	}
}
