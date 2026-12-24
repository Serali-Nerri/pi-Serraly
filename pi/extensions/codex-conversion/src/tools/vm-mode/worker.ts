import { parentPort } from "node:worker_threads";
import { getHeapSpaceStatistics } from "node:v8";
import { createContext, runInContext, Script } from "node:vm";
import { contentOutputFactorySource } from "../code-mode/content-output.ts";
import type { RuntimeContentItem } from "../code-mode/types.ts";
import { planVmCell, type VmBindings } from "./await-cell.ts";
import { VM_PRELUDE } from "./prelude.ts";
import type { VmCommand, VmMessage, VmOutcome } from "./protocol.ts";

interface VmControl {
	configure(tools: string | undefined, store: string | undefined): void;
	settle(id: number, json: string, error: unknown): void;
	pending(): number;
	track(promise: Promise<unknown>): void;
	unawaited(): string;
	fail(message: string): void;
}

const VALID_BINDING_KINDS = new Set([
	"let",
	"const",
	"class",
	"function",
	"var",
]);
const VALID_IMAGE_DETAILS = new Set(["auto", "low", "high", "original"]);
const FLUSH_SCRIPT = new Script("void 0", { filename: "vm-code-flush.js" });

const context = createContext(Object.create(null), {
	codeGeneration: { strings: false, wasm: false },
	microtaskMode: "afterEvaluate",
});
const factory: unknown = runInContext(VM_PRELUDE, context, {
	filename: "vm-code-prelude.js",
});
if (typeof factory !== "function")
	throw new Error("VM Code prelude did not start");
// Only primitives cross back to the guest, including failures: host Errors expose Function.
const control = factory((kind: unknown, a: unknown, b: unknown, c: unknown) => {
	try {
		bridge(String(kind), a, b, c);
		return undefined;
	} catch (error) {
		return errorMessage(error);
	}
}) as VmControl;
const exported = new Map<string, string>();
const scriptLexical = new Set<string>();
let cells = 0;
const IDENTIFIER = /^[$_\p{ID_Start}][$_\u200C\u200D\p{ID_Continue}]*$/u;
runInContext(
	`Object.defineProperty(globalThis, "content", { value: (${contentOutputFactorySource})(globalThis.text, globalThis.image, globalThis.audio), configurable: false, writable: false })`,
	context,
	{ filename: "vm-code-content.js" },
);
const guestGlobal = runInContext("globalThis", context) as object;
const initialGlobals = new Set(Object.getOwnPropertyNames(guestGlobal));

let active: number | undefined;
let closing = false;
let onCellSettled: ((status: string, message?: string) => void) | undefined;
let outputChars = 0;
let outputItems = 0;
let truncated = false;
let failure: string | undefined;
let outputQueue: RuntimeContentItem[] = [];
const resolvers = new Map<
	number,
	{ resolve(): void; reject(error: Error): void }
>();
const calls = new Map<number, Promise<void>>();

function send(message: VmMessage): void {
	parentPort?.postMessage(message);
}
function flushOutput(): void {
	if (outputQueue.length === 0 || active === undefined) return;
	const items = outputQueue;
	outputQueue = [];
	send({ run: active, kind: "output", items });
}
function isExit(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"name" in error &&
		error.name === "VmExit"
	);
}
function errorMessage(error: unknown): string {
	return typeof error === "object" &&
		error !== null &&
		"message" in error &&
		typeof error.message === "string"
		? error.message
		: String(error);
}
function scriptError(error: unknown): string {
	if (isExit(error)) return "";
	return errorMessage(error);
}

function bridge(kind: string, a: unknown, b: unknown, c: unknown): void {
	if (kind === "settled") {
		if (active !== undefined && onCellSettled) {
			onCellSettled(String(a), typeof b === "string" ? b : undefined);
		}
		return;
	}
	if (active === undefined || closing)
		throw new Error("Start this operation in an active exec");
	switch (kind) {
		case "bind": {
			if (
				typeof a !== "string" ||
				typeof b !== "string" ||
				!VALID_BINDING_KINDS.has(a) ||
				!IDENTIFIER.test(b)
			)
				throw new Error("Invalid binding");
			exported.set(b, a);
			break;
		}
		case "call": {
			if (
				typeof a !== "number" ||
				!Number.isSafeInteger(a) ||
				typeof b !== "string" ||
				typeof c !== "string"
			)
				throw new Error("Invalid tool call");
			flushOutput();
			const id = a;
			calls.set(
				id,
				new Promise<void>((resolve, reject) => {
					resolvers.set(id, { resolve, reject });
				}),
			);
			send({
				run: active,
				kind: "call",
				id,
				name: b,
				json: c,
			});
			break;
		}
		case "store": {
			if (typeof a !== "string" || (b !== undefined && typeof b !== "string"))
				throw new Error("Invalid stored value");
			send({
				run: active,
				kind: "store",
				key: a,
				...(typeof b === "string" ? { json: b } : {}),
			});
			break;
		}
		case "text":
			emit("text", a === undefined ? "" : String(a));
			break;
		case "audio":
			emit("audio", a === undefined ? "" : String(a));
			break;
		case "image":
			emitImage(a, b);
			break;
		case "notify":
			flushOutput();
			send({
				run: active,
				kind: "notify",
				text: a === undefined ? "" : String(a),
			});
			break;
		default:
			throw new Error("Unknown Code operation");
	}
}

function pushOutput(item: RuntimeContentItem): void {
	outputQueue.push(item);
	if (outputQueue.length >= 64) flushOutput();
}

function emit(kind: "text" | "audio", value: string): void {
	if (truncated || active === undefined) return;
	if (kind !== "audio") outputChars += value.length;
	outputItems++;
	if (outputChars > 32 * 1024 * 1024 || outputItems > 10000) {
		truncated = true;
		pushOutput({ type: "input_text", text: "[Output truncated]" });
		flushOutput();
		return;
	}
	if (kind === "text") {
		pushOutput({ type: "input_text", text: value });
		return;
	}
	pushOutput({ type: "input_audio", audio_url: value });
}

function emitImage(url: unknown, detail: unknown): void {
	if (truncated || active === undefined) return;
	if (
		typeof url !== "string" ||
		typeof detail !== "string" ||
		!VALID_IMAGE_DETAILS.has(detail)
	)
		throw new Error("Invalid image output");
	outputChars += url.length;
	outputItems++;
	if (outputChars > 32 * 1024 * 1024 || outputItems > 10000) {
		truncated = true;
		pushOutput({ type: "input_text", text: "[Output truncated]" });
		flushOutput();
		return;
	}
	pushOutput({
		type: "input_image",
		image_url: url,
		detail: detail as "auto" | "low" | "high" | "original",
	});
}

function finish(outcome: VmOutcome): void {
	if (active === undefined) return;
	flushOutput();
	const run = active;
	if (resolvers.size) send({ run, kind: "cancel" });
	active = undefined;
	closing = false;
	failure = undefined;
	resolvers.clear();
	calls.clear();
	send({ run, kind: "done", outcome });
}

function flushGuest(): void {
	// Host replies resolve guest promises, but those callbacks run only on the next evaluation.
	FLUSH_SCRIPT.runInContext(context);
}

function runScript(
	source: string,
	bindings: VmBindings,
	parseError?: unknown,
): unknown {
	let script: Script;
	try {
		script = new Script(source, { filename: "vm-code-cell.js" });
	} catch (error) {
		// A plain script reports the first await, hiding the actual syntax error.
		throw parseError ?? error;
	}
	for (const name of bindings.lexical) scriptLexical.add(name);
	return script.runInContext(context);
}

function bindingNames(): string[] {
	const names = new Set(scriptLexical);
	for (const name of Object.getOwnPropertyNames(guestGlobal))
		if (!initialGlobals.has(name) && IDENTIFIER.test(name)) names.add(name);
	return [...names].sort();
}

function bindingState(name: string): "absent" | "global" | "lexical" {
	if (!IDENTIFIER.test(name))
		throw new SyntaxError(`Identifier '${name}' has already been declared`);
	if (Object.prototype.hasOwnProperty.call(guestGlobal, name)) return "global";
	if (scriptLexical.has(name)) return "lexical";
	return "absent";
}

function declared(name: string): void {
	if (bindingState(name) !== "absent")
		throw new SyntaxError(`Identifier '${name}' has already been declared`);
}

function rejectConflicts(bindings: VmBindings): void {
	const seen = new Set<string>();
	for (const name of bindings.lexical) {
		if (
			seen.has(name) ||
			bindings.vars.includes(name) ||
			bindings.functions.includes(name)
		) {
			throw new SyntaxError(`Identifier '${name}' has already been declared`);
		}
		seen.add(name);
		declared(name);
	}
	for (const name of bindings.functions)
		if (bindingState(name) === "lexical" || lexicalExport(name)) declared(name);
	for (const name of bindings.vars)
		if (bindingState(name) === "lexical" || lexicalExport(name)) declared(name);
}

function lexicalExport(name: string): boolean {
	const kind = exported.get(name);
	return kind === "let" || kind === "const" || kind === "class";
}

async function settleGuest(message: string): Promise<void> {
	closing = true;
	flushOutput();
	if (active !== undefined && resolvers.size) {
		send({ run: active, kind: "cancel" });
	}
	resolvers.clear();
	calls.clear();
	control.fail(message);
	for (let turn = 0; turn < 20; turn++) {
		flushGuest();
		if (control.pending() === 0) return;
		await new Promise<void>((resolve) => setImmediate(resolve));
		if (control.pending() === 0) return;
		control.fail(message);
	}
	flushGuest();
}

async function finishFailure(message: string): Promise<void> {
	const text = message || "VM Code stopped";
	failure = text;
	await settleGuest(text);
	finish({ error: text });
}

async function quiescent(completion?: Promise<unknown>): Promise<boolean> {
	let notify: () => void = () => {};
	const halted = new Promise<void>((resolve) => {
		notify = resolve;
	});
	let notifySettled: () => void = () => {};
	const settledPromise = new Promise<void>((resolve) => {
		notifySettled = resolve;
	});
	let settled = completion === undefined;
	let exited = false;
	if (completion !== undefined) {
		onCellSettled = (status, message) => {
			if (settled) return;
			settled = true;
			if (status === "exit") {
				exited = true;
				notify();
			} else if (status === "error") {
				if (!failure) failure = message || "The script threw an error";
				notify();
			}
			notifySettled();
		};
		control.track(completion);
	}
	try {
		// Fast synchronous check before scheduling setImmediate ticks.
		flushGuest();
		if (failure || exited) return exited;
		if (calls.size === 0 && control.pending() === 0 && settled) return exited;

		let idleTurns = 0;
		for (let turn = 0; turn < 10_000; turn++) {
			if (failure || exited) return exited;
			const pending = [...calls.values()];
			if (pending.length) {
				idleTurns = 0;
				await Promise.race([Promise.allSettled(pending), halted]);
			} else if (!settled && control.pending() === 0) {
				idleTurns++;
				// No timers or ambient I/O exist in the VM: if nothing settled after an
				// event-loop turn with zero host calls, park until the promise settles or host kills.
				if (idleTurns >= 2) {
					await Promise.race([settledPromise, halted]);
					if (failure || exited) return exited;
					if (settled && calls.size === 0 && control.pending() === 0)
						return exited;
					idleTurns = 0;
					continue;
				}
				await new Promise<void>((resolve) => setImmediate(resolve));
			} else {
				idleTurns = 0;
				await new Promise<void>((resolve) => setImmediate(resolve));
			}
			if (failure || exited) return exited;
			flushGuest();
			if (failure || exited) return exited;
			if (calls.size === 0 && control.pending() === 0 && settled) return exited;
		}
		throw new Error("The script kept scheduling tool calls");
	} finally {
		onCellSettled = undefined;
	}
}

async function runAwaited(source: string): Promise<void> {
	const wrapped = `(async () => {\n"use strict";\n${source}\n})()`;
	const compiled = new Script(wrapped, {
		filename: `vm-code://${++cells}`,
	});
	const completion = compiled.runInContext(context) as Promise<unknown>;
	const exited = await quiescent(completion);
	if (exited) {
		const exitError = new Error("VM exited");
		exitError.name = "VmExit";
		throw exitError;
	}
}

async function run(
	message: Extract<VmCommand, { kind: "run" }>,
): Promise<void> {
	if (active !== undefined) throw new Error("An exec is already running");
	active = message.run;
	closing = false;
	outputChars = 0;
	outputItems = 0;
	truncated = false;
	failure = undefined;
	outputQueue = [];
	control.configure(
		message.input.tools !== undefined
			? JSON.stringify(message.input.tools)
			: undefined,
		message.input.store !== undefined
			? JSON.stringify(message.input.store)
			: undefined,
	);
	try {
		const planned = planVmCell(
			message.input.source,
			(name) => bindingState(name) !== "absent",
		);
		rejectConflicts(planned.bindings);
		if (planned.awaited) await runAwaited(planned.source);
		else {
			runScript(planned.source, planned.bindings, planned.parseError);
			await quiescent();
		}
		if (failure) {
			await finishFailure(failure);
			return;
		}
		const unawaitedJson = control.unawaited();
		if (unawaitedJson) {
			const missed: unknown = JSON.parse(unawaitedJson);
			if (Array.isArray(missed) && missed.length > 0) {
				const names = [
					...new Set(
						missed.filter((name): name is string => typeof name === "string"),
					),
				]
					.map((name) => `tools.${name}`)
					.join(", ");
				if (names)
					emit(
						"text",
						`[Warning: unawaited ${names} call(s) — all tools.* are async; add await to read results]`,
					);
			}
		}
		finish({});
	} catch (error) {
		if (isExit(error)) {
			await settleGuest("VM Code exited");
			finish({});
			return;
		}
		await finishFailure(failure || scriptError(error));
	}
}

function reply(message: Extract<VmCommand, { kind: "reply" }>): void {
	if (active !== message.run) return;
	const call = resolvers.get(message.id);
	if (!call) return;
	resolvers.delete(message.id);
	calls.delete(message.id);
	try {
		control.settle(
			message.id,
			message.json ?? "",
			message.error === undefined ? undefined : message.error,
		);
		call.resolve();
	} catch (error) {
		call.reject(new Error(errorMessage(error)));
		failure = scriptError(error);
	}
}

parentPort?.on("message", (message: VmCommand) => {
	if (message.kind === "bindings") {
		// Node limits old generation in this worker; Bun's supervisor measures its process.
		const memoryUsedBytes = process.versions["bun"]
			? undefined
			: getHeapSpaceStatistics().reduce(
					(total, space) =>
						space.space_name === "old_space" ||
						space.space_name === "large_object_space"
							? total + space.space_used_size
							: total,
					0,
				);
		send({
			kind: "bindings",
			id: message.id,
			names: bindingNames(),
			...(memoryUsedBytes === undefined ? {} : { memoryUsedBytes }),
		});
		return;
	}
	if (message.kind === "heapSample") {
		send({ kind: "heapSample", heapUsedBytes: process.memoryUsage().heapUsed });
		return;
	}
	if (message.kind === "cancel") {
		if (active !== message.run || closing) return;
		// Unblock the host wait and reject the guest promises. Let quiescent
		// drain catch/finally before reusing the context; refuse new effects.
		closing = true;
		control.fail("VM Code cancelled");
		for (const call of resolvers.values()) call.resolve();
		resolvers.clear();
		calls.clear();
		return;
	}
	if (message.kind === "run")
		void run(message).catch((error) => finish({ error: scriptError(error) }));
	else reply(message);
});

process.on("unhandledRejection", (reason) => {
	if (active === undefined || failure) return;
	failure = scriptError(reason);
});
process.on("uncaughtException", (error) => {
	if (active === undefined || failure) return;
	failure = scriptError(error);
});
