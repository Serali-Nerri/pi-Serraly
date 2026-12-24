import { setTimeout as delay } from "node:timers/promises";
import {
	DEFAULT_EXEC_OUTPUT_TOKENS,
	runningCellStatus,
} from "../shared/exec-source.ts";
import { formatRunningShellGuidance } from "../shared/execution-copy.ts";
import {
	formatCellTextValue,
	formatCommandOutput,
} from "../shared/cell-text.ts";
import { withCancel, type Context } from "@earendil-works/pi-roam/v1";
import type { ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { Host, Runtime } from "psychoscript";
import type { ShellSessions } from "../shell/sessions.ts";
import type { CellOutput } from "./cell-output.ts";
import {
	cellRuntimeOptions,
	outputGlobals,
	visibleText,
} from "../shared/psychoscript-runtime.ts";
import { type CellTools, toolGlobals } from "./cell-tools.ts";
import type { PsychoscriptStore } from "./psychoscript-store.ts";

// The cell's token budget decides what the agent reads. Durable's cap is only a backstop.
export const CELL_OUTPUT_LIMITS = {
	maxBytes: 4 * 1024 * 1024,
	maxLines: Number.MAX_SAFE_INTEGER,
};
export const CELL_GLOBALS =
	"tools, text, image, audio, generatedImage, store, load, exit, console, api, ALL_TOOLS";
export const limit = (maxTokens?: number) =>
	maxTokens === undefined ? {} : { maxTokens };

export type ActiveCell = {
	readonly tools: CellTools;
	readonly id: string;
	readonly controller: AbortController;
	readonly outputs: CellOutput;
	readonly maxTokens: number;
	/** Waits that returned while it was still running. */
	waits: number;
	done: Promise<void>;
	error?: string;
	exited: boolean;
	evaluating: boolean;
	finished: boolean;
};

export function cellResult(
	cell: ActiveCell,
	finished: boolean,
	allowAudio: boolean,
	options: { maxTokens?: number; notebook?: string },
) {
	const { notebook } = options;
	const error = cell.error && visibleText(cell.error);
	const guidance = cell.tools.activity.guidance(error);
	if (!finished) guidance.unshift(runningCellStatus(cell.id));
	const notice = guidance.join("\n");
	const { text, output, codexAudio } = cell.outputs.take(
		allowAudio,
		options.maxTokens ?? cell.maxTokens,
		[notice, error ?? ""].filter(Boolean),
	);
	return {
		output,
		details: {
			...cell.tools.activity.take(cell.id, !finished, notebook),
			...(notice ? { notice } : {}),
			...(codexAudio ? { codexAudio } : {}),
		},
		...(cell.error ? { isError: true } : {}),
		...(finished && !cell.error && cell.tools.handoff !== undefined
			? { control: { handoff: cell.tools.handoff } }
			: {}),
		structuredOutput: {
			cellId: cell.id,
			...(notebook ? { notebook } : {}),
			text,
			status: !finished ? "running" : cell.error ? "error" : "done",
			...(error ? { error } : {}),
		},
	};
}

/** The IDs look alike. A shell passed to wait is read instead of losing a turn. */
export async function waitForShell(
	id: string,
	shells: ShellSessions | undefined,
	options: { yieldMs: number; maxTokens?: number },
	api: ToolExecutionApi,
	context: Context,
) {
	const unknown = new Error("Unknown cell_id: " + id);
	if (!shells || !/^\d+$/.test(id)) throw unknown;
	const result = await shells
		.invoke(
			"write_stdin",
			{
				session_id: Number(id),
				yield_time_ms: options.yieldMs,
				max_output_tokens: options.maxTokens ?? DEFAULT_EXEC_OUTPUT_TOKENS,
			},
			api,
			context.abortSignal ?? new AbortController().signal,
		)
		.catch((error: unknown) => {
			context.abortSignal?.throwIfAborted();
			throw new Error(unknown.message, { cause: error });
		});
	const running = typeof result === "object" && "session_id" in result;
	const notice = running ? formatRunningShellGuidance([Number(id)]) : "";
	const text = formatCellTextValue(
		typeof result === "string" ? result : formatCommandOutput(result, true),
		new Map(),
	);
	return {
		output: [notice && notice + "\n", text]
			.filter(Boolean)
			.map((text) => ({ type: "text" as const, text })),
		details: {
			calls: [{ name: "write_stdin", sessionId: Number(id), failed: false }],
			omitted: 0,
			yielded: false,
			...(notice ? { notice } : {}),
		},
		structuredOutput: { text, status: running ? "running" : "done" },
	};
}

export const waitForCell = async (
	cell: ActiveCell,
	yieldMs: number,
	context: Context,
) => {
	const timeout = withCancel(context);
	const cancel = () => cell.controller.abort();
	let finished: boolean;
	context.abortSignal?.addEventListener("abort", cancel, { once: true });
	try {
		if (context.abortSignal?.aborted) cancel();
		context.abortSignal?.throwIfAborted();
		finished = await Promise.race([
			cell.done.then(() => true),
			delay(yieldMs, false, { signal: timeout.context.abortSignal }),
		]);
		// Check before detaching: new calls pause until the next wait.
		if (
			!finished &&
			cell.evaluating &&
			!cell.tools.hasPendingCalls &&
			!cell.controller.signal.aborted
		) {
			cancel();
			await cell.done;
			cell.error =
				"Your script stalled and was stopped. Earlier changes may remain.";
			finished = true;
		}
	} finally {
		timeout.cancel();
		await cell.tools.detach();
		context.abortSignal?.removeEventListener("abort", cancel);
		if (context.abortSignal?.aborted) await cell.done;
	}
	context.abortSignal?.throwIfAborted();
	// Draining the last call often finishes the cell. Don't spend a wait on that.
	return (
		finished || Promise.race([cell.done.then(() => true), delay(0, false)])
	);
};

// Host functions captured in a closure resolve the caller at invocation,
// not the cell that created the closure. Concurrent evaluations use call.key.
export function cellRuntime(
	typescript: boolean,
	currentStore: () => PsychoscriptStore,
	resolved: Map<string, string>,
	current: (key?: string) => ActiveCell | undefined,
) {
	const active = (key?: string) => {
		const cell = current(key);
		return cell?.controller.signal.aborted ? undefined : cell;
	};
	const commandOutputs = new Map<string, boolean>();
	const print = (prefix = "") =>
		Host.fn((args: readonly unknown[], call) =>
			active(call.key)?.outputs.text(
				prefix +
					args
						.map((value) => formatCellTextValue(value, commandOutputs))
						.join(" "),
			),
		);
	const text = print();
	return Runtime.make({
		typescript,
		...cellRuntimeOptions,
		globals: () => ({
			text,
			console: {
				log: text,
				info: text,
				debug: text,
				warn: print("[warn] "),
				error: print("[error] "),
			},
			store: Host.fn((callArgs: readonly unknown[], call) => {
				if (!active(call.key)) return;
				const key = String(callArgs[0] ?? "");
				if (!key)
					throw Host.fail(
						"TypeError",
						"store(key, value) requires a non-empty key",
					);
				if (callArgs.length < 2 || callArgs[1] === undefined) {
					currentStore().set(key, undefined);
					return;
				}
				currentStore().set(key, JSON.stringify(callArgs[1]));
			}),
			load: Host.fn((callArgs: readonly unknown[]) => {
				const key = String(callArgs[0] ?? "");
				const raw = currentStore().get(key);
				return raw === undefined ? undefined : JSON.parse(raw);
			}),

			exit: Host.fn((_args, call) => {
				const cell = current(call.key);
				if (cell) {
					cell.exited = true;
					cell.controller.abort();
					throw Host.fail("Exit", "__PCC_EXIT__");
				}
			}),
			...outputGlobals(Host, (key) => active(key)?.outputs.media),
			...toolGlobals((key) => active(key)?.tools, resolved, commandOutputs),
		}),
	});
}
