import { inspect } from "node:util";
import { serialize } from "node:v8";
import { AsyncLocalStorage } from "node:async_hooks";
import {
	CheckpointRestoreError,
	checkpointRoots,
	emptyState,
	PortableGraph,
} from "./portable-state.ts";
import { LiveEvaluator } from "./live-evaluator.ts";
import { formatCommandOutput } from "../code-mode/command-output.ts";
import {
	createAudioOutput,
	createContentOutput,
} from "../code-mode/content-output.ts";
import type { RuntimeContentItem } from "../code-mode/types.ts";
import type {
	TsWorkerCommand,
	TsWorkerEnvelope,
	TsWorkerInput,
	TsWorkerMessage,
	TsWorkerToolsConfig,
} from "./worker-protocol.ts";

if (!process.send) throw new Error("TS execution requires a worker channel");
process.once("disconnect", () => process.exit(1));
const pending = new Map<
	number,
	{ resolve(value: unknown): void; reject(error: Error): void }
>();
let nextRequest = 0;
const provenance = new AsyncLocalStorage<number>();
const send = (message: TsWorkerMessage): void => {
	const runId = provenance.getStore();
	if (runId === undefined) throw new Error("TS output has no originating cell");
	const envelope: TsWorkerEnvelope = { runId, message };
	process.send?.(envelope);
};
let started = false;
let activeRun: number | undefined;
let evaluator: LiveEvaluator | undefined;
const liveGraph = new PortableGraph();
const liveModuleCache = new Map<string, unknown>();
const liveModuleBindings = new Map<string, unknown>();
let liveStore: Record<string, unknown> = {};
let startupFinished = false;
let startupFailure: { name: string; message: string } | undefined;
const completedStartupHooks = new Set<string>();
const hookContext = new AsyncLocalStorage<"startup" | "tool_result">();
type LiveHook = {
	name: string;
	type: "startup" | "tool_result";
	invoke: (event: unknown) => unknown;
};
let liveHooks: LiveHook[] = [];
const liveToolResults = new WeakMap<object, string>();
let liveConsoleOutput: (text: string) => void = () => {};
let restoreFailure: string | undefined;
let failedRestoreBindings: string[] = [];
let cachedToolsVersion = -1;
let cachedToolsConfig: TsWorkerToolsConfig = {
	toolNames: {},
	toolMetadata: [],
	outputHints: {},
};
let cachedLiveToolsObject: Record<string, unknown> | undefined;
let cachedLiveAllTools: unknown;
let lastCheckpointBytes: Buffer | undefined;
let lastCheckpointSkipped: { name: string; reason: string }[] = [];
let lastCheckpointHadBindings = false;
let liveStoreDirty = false;
let lastLiveBindings: Record<
	string,
	import("./portable-state.ts").BindingRecipe
> = {};
let liveStoreAllPrimitives = true;
let activeLiveDispatchHooks: (
	type: "startup" | "tool_result",
	event: unknown,
) => Promise<void> = async () => {};
let activeLiveText: (value: unknown) => void = () => {};
let activeLiveImage: (value: unknown, detail?: unknown) => void = () => {};
let activeLiveAudio: (value: unknown) => void = () => {};
let activeLiveContent: (value: unknown) => void = () => {};
let activeLiveGeneratedImage: (value: unknown) => void = () => {};
let activeLiveNotify: (value: unknown) => void = () => {};
let activeLiveStore: (key: string, value: unknown) => void = () => {};
let activeLiveLoad: (key: string) => unknown = () => undefined;

process.on("message", (reply: TsWorkerCommand) => {
	if ("kind" in reply) {
		if (activeRun !== undefined || (started && reply.input.mode !== "live"))
			throw new Error("TS worker already started");
		started = true;
		activeRun = reply.runId;
		void provenance.run(reply.runId, async () => {
			try {
				await run(reply.input);
			} catch (error) {
				send({
					kind: "error",
					error:
						error instanceof Error
							? `${error.name}: ${error.message}`
							: String(error),
				});
			} finally {
				activeRun = undefined;
			}
		});
		return;
	}
	const request = pending.get(reply.id);
	if (!request) return;
	pending.delete(reply.id);
	if (reply.error !== undefined) request.reject(new Error(reply.error));
	else request.resolve(reply.value);
});
function request(
	operation: "tool" | "import",
	name: string,
	value: unknown,
): Promise<unknown> {
	if (provenance.getStore() !== activeRun || activeRun === undefined)
		return Promise.reject(
			new Error(
				"The originating TS cell has finished; start this operation in an active cell",
			),
		);
	return new Promise((resolve, reject) => {
		const id = ++nextRequest;
		pending.set(id, { resolve, reject });
		send({ kind: "request", id, operation, name, input: value });
	});
}

function stringify(value: unknown): string {
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		try {
			return (
				JSON.stringify(
					value,
					(_key, item: unknown) =>
						typeof item === "bigint" ? `${item}n` : item,
					2,
				) ?? String(value)
			);
		} catch {
			return inspect(value, { depth: 8, maxArrayLength: 1000 });
		}
	}
}
function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildToolsProxy(
	toolNames: Record<string, string>,
	live: boolean,
	toolResults: WeakMap<object, string>,
	dispatch: (type: "startup" | "tool_result", event: unknown) => Promise<void>,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [exposed, name] of Object.entries(toolNames)) {
		out[exposed] = async (...args: unknown[]) => {
			const toolInput = args.length <= 1 ? args[0] : args;
			let value: unknown;
			try {
				if (hookContext.getStore() === "startup")
					throw new Error(
						"Tools are unavailable in startup hooks. Run tool-dependent work in a normal cell after startup",
					);
				value = await request("tool", name, toolInput);
				if (live && evaluator) value = evaluator.values.clone(value);
			} catch (cause) {
				await dispatch("tool_result", {
					type: "tool_result",
					toolName: name,
					input: toolInput,
					status: "error",
					error: cause instanceof Error ? cause.message : String(cause),
				});
				throw live && evaluator ? evaluator.values.error(cause) : cause;
			}
			if (typeof value === "object" && value !== null)
				toolResults.set(value, name);
			await dispatch("tool_result", {
				type: "tool_result",
				toolName: name,
				input: toolInput,
				status: "success",
				result: value,
			});
			return value;
		};
	}
	return out;
}

async function run(input: TsWorkerInput): Promise<void> {
	const live = input.mode === "live";
	if (live && restoreFailure) {
		send({
			kind: "live-done",
			state: input.state,
			skipped: [],
			sourceStarted: false,
			error: restoreFailure,
			restoreFailed: failedRestoreBindings,
		});
		return;
	}
	const toolsChanged =
		input.tools !== undefined && input.toolsVersion !== cachedToolsVersion;
	if (input.tools !== undefined) {
		cachedToolsConfig = input.tools;
		cachedToolsVersion = input.toolsVersion;
	}
	const toolsConfig = cachedToolsConfig;

	const graph = live ? liveGraph : new PortableGraph();
	let outputChars = 0;
	let outputItems = 0;
	let outputTruncated = false;
	const emit = (items: RuntimeContentItem[]): void => {
		if (outputTruncated || items.length === 0) return;
		const batch: RuntimeContentItem[] = [];
		for (let i = 0; i < items.length; i++) {
			const item = items[i]!;
			const size = item.text?.length ?? item.image_url?.length ?? 0;
			if (outputChars + size > 32 * 1024 * 1024 || outputItems >= 10000) {
				outputTruncated = true;
				batch.push({ type: "input_text", text: "[TS cell output truncated]" });
				break;
			}
			outputChars += size;
			outputItems++;
			batch.push(item);
		}
		if (batch.length > 0) send({ kind: "output", items: batch });
	};
	if (live)
		liveConsoleOutput = (text) => {
			if (activeRun !== undefined && provenance.getStore() === activeRun)
				emit([{ type: "input_text", text }]);
		};
	const toolResults = live ? liveToolResults : new WeakMap<object, string>();
	const moduleCache = live ? liveModuleCache : new Map<string, unknown>();
	const moduleBindings = live ? liveModuleBindings : new Map<string, unknown>();
	const importModule = async (
		specifier: string,
		options?: ImportCallOptions,
	): Promise<unknown> => {
		const bindingKey = options
			? JSON.stringify([specifier, options])
			: specifier;
		const bound = moduleBindings.get(bindingKey);
		if (bound) return bound;
		const resolved = await request("import", specifier, undefined);
		if (typeof resolved !== "string")
			throw new Error("TS import resolution did not return a module URL");
		const key = options ? JSON.stringify([resolved, options]) : resolved;
		const module: unknown =
			moduleCache.get(key) ?? (await import(resolved, options));
		moduleCache.set(key, module);
		moduleBindings.set(bindingKey, module);
		graph.registerModule(module, specifier, "*", options?.with);
		if (typeof module === "object" && module !== null)
			for (const name of Object.keys(module))
				graph.registerModule(
					Reflect.get(module, name),
					specifier,
					name,
					options?.with,
				);
		return module;
	};
	const text = (value: unknown): void => {
		const toolName = record(value) ? toolResults.get(value) : undefined;
		const hint = toolName ? toolsConfig.outputHints[toolName] : undefined;
		const output =
			hint && record(value) && typeof value["output"] === "string"
				? formatCommandOutput(value, hint === "plain-command")
				: stringify(value);
		emit([{ type: "input_text", text: output }]);
	};
	const image = (value: unknown, detail?: unknown): void => {
		let url: string | undefined;
		let embeddedDetail: unknown;
		if (typeof value === "string") url = value;
		else if (record(value) && typeof value["image_url"] === "string") {
			url = value["image_url"];
			embeddedDetail = value["detail"];
		} else if (
			record(value) &&
			value["type"] === "image" &&
			typeof value["data"] === "string" &&
			typeof value["mimeType"] === "string"
		) {
			url = value["data"].toLowerCase().startsWith("data:")
				? value["data"]
				: `data:${value["mimeType"]};base64,${value["data"]}`;
			if (record(value["_meta"]))
				embeddedDetail = value["_meta"]["codex/imageDetail"];
		}
		if (
			!url ||
			!/^data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test(url)
		)
			throw new Error(
				"image expects base64 image data; remote image URLs are unavailable",
			);
		const requested = detail ?? embeddedDetail ?? "high";
		if (
			requested !== "auto" &&
			requested !== "low" &&
			requested !== "high" &&
			requested !== "original"
		)
			throw new Error("image detail must be auto, low, high or original");
		emit([{ type: "input_image", image_url: url, detail: requested }]);
	};
	const audio = createAudioOutput(
		(url) => emit([{ type: "input_audio", audio_url: url }]),
		text,
	);
	const generatedImage = (value: unknown): void => {
		if (
			!record(value) ||
			typeof value["image_url"] !== "string" ||
			(value["output_hint"] !== undefined &&
				typeof value["output_hint"] !== "string")
		)
			throw new Error(
				"generatedImage expects an image result with an optional string output_hint",
			);
		image(value);
		if (value["output_hint"] !== undefined) text(value["output_hint"]);
	};
	const content = createContentOutput(text, image, audio);
	const hooks: LiveHook[] = [];
	if (live) liveHooks = hooks;
	const dispatchHooks = async (
		type: "startup" | "tool_result",
		event: unknown,
	): Promise<void> => {
		if (hookContext.getStore()) return;
		const activeList = live ? liveHooks : hooks;
		if (
			activeList.length === 0 &&
			!(type === "startup" && live && startupFailure)
		)
			return;
		const selected = activeList.filter((hook) => hook.type === type);
		if (type === "startup" && live && startupFailure) {
			if (selected.some((hook) => hook.name === startupFailure?.name))
				throw new Error(startupFailure.message);
			startupFailure = undefined;
		}
		if (selected.length === 0) return;
		await hookContext.run(type, async () => {
			for (const hook of selected) {
				if (type === "startup" && live && completedStartupHooks.has(hook.name))
					continue;
				try {
					await hook.invoke(
						live && evaluator
							? evaluator.values.clone(event)
							: structuredClone(event),
					);
					if (type === "startup" && live) completedStartupHooks.add(hook.name);
				} catch (cause) {
					if (type === "startup") {
						const message = `TS startup hook ${hook.name} failed: ${cause instanceof Error ? cause.message : String(cause)}. The cell body did not run; earlier hook mutations remain. Unpin ${hook.name}, then retry`;
						if (live) startupFailure = { name: hook.name, message };
						throw new Error(message);
					}
					text(
						`TS hook ${hook.name} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
					);
				}
			}
		});
	};
	if (live) activeLiveDispatchHooks = dispatchHooks;

	const resolveModuleNode = (
		node: Extract<
			import("./portable-state.ts").PortableNode,
			{ kind: "module" }
		>,
	): unknown => {
		const key = node.attributes
			? JSON.stringify([node.specifier, { with: node.attributes }])
			: node.specifier;
		const module = moduleBindings.get(key);
		if (typeof module !== "object" || module === null)
			throw new Error(`Cannot restore module ${node.specifier}`);
		return node.imported === "*" ? module : Reflect.get(module, node.imported);
	};

	const prepareRestoredModules = async (
		restoredState: import("./portable-state.ts").PortableState,
	): Promise<Record<string, unknown>> => {
		const recipes: Record<string, unknown> = {};
		for (const binding of Object.values(restoredState.bindings)) {
			if (!binding.module) continue;
			const module = await importModule(
				binding.module.specifier,
				binding.module.attributes
					? { with: binding.module.attributes }
					: undefined,
			);
			if (typeof module !== "object" || module === null)
				throw new Error(`Cannot restore module binding ${binding.name}`);
			recipes[binding.name] =
				binding.module.imported === "*"
					? module
					: Reflect.get(module, binding.module.imported);
		}
		for (const node of Object.values(restoredState.nodes))
			if (node.kind === "module")
				await importModule(
					node.specifier,
					node.attributes ? { with: node.attributes } : undefined,
				);
		return recipes;
	};

	const pinSet = new Set(input.state.pins);
	const hookBindings = Object.values(input.bindings)
		.filter((binding) => binding.hook && pinSet.has(binding.name))
		.sort((a, b) => a.name.localeCompare(b.name));

	let storeValues: Record<string, unknown> = live ? liveStore : {};
	const store = (key: string, value: unknown): void => {
		const isPrim =
			value === null ||
			value === undefined ||
			(typeof value !== "object" && typeof value !== "function");
		if (
			!isPrim ||
			!Object.hasOwn(storeValues, key) ||
			!Object.is(storeValues[key], value)
		) {
			if (live) liveStoreDirty = true;
		}
		if (!isPrim && live) liveStoreAllPrimitives = false;
		if (key === "__proto__") {
			Object.defineProperty(storeValues, key, {
				value,
				enumerable: true,
				writable: true,
				configurable: true,
			});
		} else {
			storeValues[key] = value;
		}
	};
	const load = (key: string): unknown =>
		Object.hasOwn(storeValues, key) ? storeValues[key] : undefined;

	if (live) {
		const restore = input.restore ?? (!evaluator ? input.state : undefined);
		const firstInit = !evaluator;
		if (!evaluator) {
			evaluator = new LiveEvaluator((chunk) => liveConsoleOutput(chunk));
			graph.registerRealm(evaluator.intrinsics);
		}
		activeLiveText = text;
		activeLiveImage = image;
		activeLiveAudio = audio;
		activeLiveContent = content;
		activeLiveGeneratedImage = generatedImage;
		activeLiveNotify = (value: unknown) =>
			send({ kind: "notify", text: stringify(value) });
		activeLiveStore = store;
		activeLiveLoad = load;
		const needToolsInstall = toolsChanged || !cachedLiveToolsObject;
		if (needToolsInstall) {
			cachedLiveToolsObject = buildToolsProxy(
				toolsConfig.toolNames,
				true,
				toolResults,
				(type, event) => activeLiveDispatchHooks(type, event),
			);
			cachedLiveAllTools = evaluator.values.clone(toolsConfig.toolMetadata);
		}
		let recipes: Record<string, unknown> = {};
		if (restore) {
			recipes = await prepareRestoredModules(restore);
		}
		if (firstInit) {
			evaluator.install({
				...(restore ? { __recipes: recipes } : {}),
				__tsImport: async (specifier: string, options?: ImportCallOptions) => {
					try {
						return await importModule(specifier, options);
					} catch (cause) {
						throw evaluator?.values.error(cause);
					}
				},
				__tsPrepareRecipe: (
					name: string,
					value: unknown,
					forceName: boolean,
				) => {
					if (typeof value === "function" && (forceName || !value.name))
						Object.defineProperty(value, "name", {
							value: name,
							configurable: true,
						});
					return value;
				},
				__tsRegisterRecipe: (name: string, value: unknown) => {
					if (typeof value === "function" && !value.name)
						Object.defineProperty(value, "name", {
							value: name,
							configurable: true,
						});
					graph.registerRecipe(value, name);
					return value;
				},
				exit: () => {
					throw new Error("TS cell exited; earlier live mutations remain");
				},
				tools: cachedLiveToolsObject,
				ALL_TOOLS: cachedLiveAllTools,
				text: (value: unknown) => activeLiveText(value),
				image: (value: unknown, detail?: unknown) =>
					activeLiveImage(value, detail),
				audio: (value: unknown) => activeLiveAudio(value),
				content: (value: unknown) => activeLiveContent(value),
				generatedImage: (value: unknown) => activeLiveGeneratedImage(value),
				notify: (value: unknown) => activeLiveNotify(value),
				store: (key: string, value: unknown) => activeLiveStore(key, value),
				load: (key: string) => activeLiveLoad(key),
			});
		} else if (restore || needToolsInstall) {
			evaluator.install({
				...(restore ? { __recipes: recipes } : {}),
				...(needToolsInstall
					? {
							tools: cachedLiveToolsObject,
							ALL_TOOLS: cachedLiveAllTools,
						}
					: {}),
			});
		}
		let error: string | undefined;
		let sourceStarted = false;
		try {
			if (restore) {
				const retained = Object.values(restore.bindings).filter(
					(binding) => binding.kind !== "type",
				);
				const deferred = new Set(checkpointRoots(restore));
				try {
					const lexicalPrelude = retained
						.filter((binding) => binding.source)
						.map(
							(binding) =>
								`__recipes[${JSON.stringify(binding.name)}] = __tsPrepareRecipe(${JSON.stringify(binding.name)}, ${binding.source}, ${binding.kind === "function"});`,
						)
						.join("\n");
					if (lexicalPrelude) await evaluator.evaluate(lexicalPrelude);
					const decoded = graph.decode(
						restore,
						(name) => recipes[name],
						resolveModuleNode,
					);
					if (record(decoded.values["__tsStore"])) {
						storeValues = decoded.values["__tsStore"];
						liveStoreAllPrimitives = Object.values(storeValues).every(
							(val) =>
								val === null ||
								val === undefined ||
								(typeof val !== "object" && typeof val !== "function"),
						);
					}
					evaluator.install({ __restoredValues: decoded.values });
					const buildDecls = (late: boolean): string =>
						retained
							.filter((binding) => deferred.has(binding.name) === late)
							.map(
								(binding) =>
									`${binding.kind === "const" || binding.kind === "import" ? "const" : "let"} ${binding.name} = __restoredValues[${JSON.stringify(binding.name)}];`,
							)
							.join("\n");
					const dataPrelude = buildDecls(false);
					if (dataPrelude) await evaluator.evaluate(dataPrelude);
					await decoded.restoreCheckpoints((name) => recipes[name]);
					const checkpointPrelude = buildDecls(true);
					if (checkpointPrelude) await evaluator.evaluate(checkpointPrelude);
					lastLiveBindings = input.restore
						? { ...lastLiveBindings, ...restore.bindings }
						: restore.bindings;
				} catch (cause) {
					const message = `TS checkpoint restoration failed: ${cause instanceof Error ? cause.message : String(cause)}. The cell body did not run and the saved checkpoint was preserved. Unpin the affected checkpoint binding or reset before retrying`;
					if (!input.restore) {
						failedRestoreBindings =
							cause instanceof CheckpointRestoreError
								? cause.bindings
								: [...deferred];
						restoreFailure = message;
					}
					throw new Error(message);
				}
			}
			if (hookBindings.length > 0) {
				const hookNames = hookBindings.map((binding) => binding.name);
				const readHooks = evaluator.readBindings(hookNames);
				for (const binding of hookBindings) {
					const invoke: unknown = readHooks.values[binding.name];
					if (typeof invoke === "function" && binding.hook)
						hooks.push({
							name: binding.name,
							type: binding.hook,
							invoke: (event) => invoke(event),
						});
				}
			}
			if (!input.captureOnly && !startupFinished) {
				if (hooks.length > 0 || startupFailure)
					await dispatchHooks("startup", { type: "startup" });
				startupFinished = true;
			}
			if (!input.captureOnly) {
				sourceStarted = true;
				lastLiveBindings = input.bindings;
				await evaluator.evaluate(input.javascript);
			}
		} catch (cause) {
			error =
				cause instanceof Error
					? `${cause.name}: ${cause.message}`
					: String(cause);
		}
		// Awaiting host replies cannot settle arbitrary user finally/catch continuations.
		// A terminal worker error makes the host stop this heap before another cell.
		if (pending.size)
			throw new Error(
				`The cell ended while tool or import calls were still running. Wait for every call to settle.${error ? `\n${error}` : ""}`,
			);
		if (restoreFailure) {
			send({
				kind: "live-done",
				state: input.state,
				skipped: [],
				sourceStarted: false,
				error: restoreFailure,
				restoreFailed: failedRestoreBindings,
			});
			return;
		}
		liveStore = storeValues;
		const captureBindings =
			sourceStarted || input.captureOnly
				? input.bindings
				: Object.keys(input.state.bindings).length > 0
					? input.state.bindings
					: lastLiveBindings;
		const captureNames: string[] = [];
		let totalBindingCount = 0;
		for (const name in captureBindings) {
			if (!Object.hasOwn(captureBindings, name)) continue;
			totalBindingCount++;
			if (captureBindings[name]?.kind !== "type") {
				captureNames.push(name);
			}
		}
		// Timers can mutate bindings and stored objects between cells. Only a
		// primitive store with no bindings can be checked without reading the heap.
		if (
			input.previousCheckpointCommitted &&
			lastCheckpointBytes &&
			!error &&
			sourceStarted &&
			!lastCheckpointHadBindings &&
			totalBindingCount === 0 &&
			!liveStoreDirty &&
			liveStoreAllPrimitives
		) {
			send({
				kind: "live-done",
				state: emptyState(),
				unchanged: true,
				sourceStarted,
				skipped: lastCheckpointSkipped,
			});
			return;
		}
		const { values, unreadable } = evaluator.readBindings(captureNames);
		// Writes during asynchronous checkpoint preparation belong to the next check too.
		liveStoreDirty = false;
		for (const _ in storeValues) {
			values["__tsStore"] = storeValues;
			break;
		}
		try {
			await graph.prepareCheckpoints(values, captureBindings);
			const capture = graph.capture(
				values,
				captureBindings,
				input.state.pins,
				input.state.imports,
			);
			const encodedBytes = serialize(capture.state);
			if (encodedBytes.byteLength > input.maxStateBytes)
				throw new Error(
					"Notebook checkpoint exceeds the storage limit; release large bindings or retain less data before checkpointing",
				);
			const unreadableNames = new Set(unreadable.map(({ name }) => name));
			const allSkipped = [
				...unreadable,
				...capture.skipped.filter(({ name }) => !unreadableNames.has(name)),
			];
			const hasLostPin = allSkipped.some(({ name }) => pinSet.has(name));
			const canCommit =
				!error && !input.captureOnly && !input.restore && !hasLostPin;
			const unchanged =
				canCommit &&
				input.previousCheckpointCommitted &&
				lastCheckpointBytes !== undefined &&
				encodedBytes.equals(lastCheckpointBytes);
			lastCheckpointBytes = canCommit ? encodedBytes : undefined;
			lastCheckpointSkipped = allSkipped;
			lastCheckpointHadBindings = totalBindingCount > 0;
			send({
				kind: "live-done",
				state: emptyState(),
				...(unchanged ? { unchanged: true } : { stateBytes: encodedBytes }),
				sourceStarted,
				skipped: allSkipped,
				...(error ? { error } : {}),
			});
		} catch (cause) {
			lastCheckpointBytes = undefined;
			send({
				kind: "live-done",
				sourceStarted,
				state: {
					version: 1,
					roots: {},
					nodes: {},
					bindings: {},
					pins: [],
					imports: input.state.imports,
				},
				skipped: unreadable,
				captureError: cause instanceof Error ? cause.message : String(cause),
				...(error ? { error } : {}),
			});
		}
		return;
	}

	// Isolated execution mode (disposable worker)
	const initialGlobals = new Set(Reflect.ownKeys(globalThis));
	const tools = buildToolsProxy(
		toolsConfig.toolNames,
		false,
		toolResults,
		dispatchHooks,
	);
	const recipes = await prepareRestoredModules(input.state);
	const retained = Object.values(input.state.bindings).filter(
		(binding) => binding.kind !== "type",
	);
	// Data is decoded after all recipe functions exist; functions close over these real lexical bindings.
	const lexicalPrelude = retained
		.filter((binding) => binding.source)
		.map((binding) => {
			const recipe = `__recipes[${JSON.stringify(binding.name)}]`;
			return `${recipe} = __tsPrepareRecipe(${JSON.stringify(binding.name)}, ${binding.source}, ${binding.kind === "function"});`;
		})
		.join("\n");
	const deferred = new Set(checkpointRoots(input.state));
	const declarations = (late: boolean): string =>
		retained
			.filter((binding) => deferred.has(binding.name) === late)
			.map(
				(binding) =>
					`${binding.kind === "const" || binding.kind === "import" ? "const" : "let"} ${binding.name} = __values[${JSON.stringify(binding.name)}];`,
			)
			.join("\n");
	const dataPrelude = declarations(false);
	const checkpointPrelude = declarations(true);
	// Older notebooks may already own this name; preserve their value and closures.
	const contentPrelude = retained.some((binding) => binding.name === "content")
		? ""
		: "const content = __tsContent;\n";
	const names = Object.keys(input.bindings).filter(
		(name) => input.bindings[name]?.kind !== "type",
	);
	const body = `"use strict";\n${contentPrelude}${lexicalPrelude}\nconst __decoded = __decode(__recipes); const __values = __decoded.values;\n${dataPrelude}\nawait __decoded.restoreCheckpoints(name => eval(name));\n${checkpointPrelude}\nawait __tsInitializeHooks({${hookBindings.map((binding) => binding.name).join(",")}});\n${input.javascript}\nreturn {${names.join(",")}};`;
	const AsyncFunction: new (
		...parameters: string[]
	) => (...args: unknown[]) => Promise<Record<string, unknown>> =
		Object.getPrototypeOf(async function () {}).constructor;
	const fn = new AsyncFunction(
		"__recipes",
		"__decode",
		"__tsImport",
		"__tsRegisterRecipe",
		"__tsPrepareRecipe",
		"__tsInitializeHooks",
		"tools",
		"ALL_TOOLS",
		"text",
		"image",
		retained.some((binding) => binding.name === "audio")
			? "__tsAudio"
			: "audio",
		"__tsContent",
		"generatedImage",
		"notify",
		"exit",
		"store",
		"load",
		body,
	);
	const values = await fn(
		recipes,
		(resolved: Record<string, unknown>) => {
			const decoded = graph.decode(
				input.state,
				(name) => resolved[name],
				resolveModuleNode,
			);
			const stored = decoded.values["__tsStore"];
			if (record(stored)) storeValues = stored;
			return decoded;
		},
		importModule,
		(name: string, value: unknown) => {
			if (typeof value === "function" && !value.name)
				Object.defineProperty(value, "name", {
					value: name,
					configurable: true,
				});
			graph.registerRecipe(value, name);
			return value;
		},
		(name: string, value: unknown, forceName: boolean) => {
			if (typeof value === "function" && (forceName || !value.name))
				Object.defineProperty(value, "name", {
					value: name,
					configurable: true,
				});
			return value;
		},
		async (hookValues: Record<string, unknown>) => {
			for (const binding of hookBindings) {
				const invoke = hookValues[binding.name];
				if (typeof invoke === "function" && binding.hook)
					hooks.push({
						name: binding.name,
						type: binding.hook,
						invoke: (event) => invoke(event),
					});
			}
			await dispatchHooks("startup", { type: "startup" });
		},
		tools,
		toolsConfig.toolMetadata,
		text,
		image,
		audio,
		content,
		generatedImage,
		(value: unknown) => send({ kind: "notify", text: stringify(value) }),
		() => {
			throw new Error("TS cell exited without committing state");
		},
		store,
		load,
	);
	if (pending.size)
		throw new Error("TS cell has unawaited tool/import requests");
	for (const key of Reflect.ownKeys(globalThis))
		if (!initialGlobals.has(key))
			throw new Error(
				`globalThis.${String(key)} cannot transfer; declare a top-level binding instead`,
			);
	for (const binding of Object.values(input.bindings))
		if (binding.module)
			graph.registerRecipe(values[binding.name], binding.name);
	// An unused fresh store is not a write: overlapping cells must not invent competing roots.
	if (
		Object.hasOwn(input.state.roots, "__tsStore") ||
		Object.keys(storeValues).length
	)
		values["__tsStore"] = storeValues;
	await graph.prepareCheckpoints(values, input.bindings);
	const candidate = graph.encode(
		values,
		input.bindings,
		input.state.pins,
		input.state.imports,
	);
	const encodedBytes = serialize(candidate);
	if (encodedBytes.byteLength > input.maxStateBytes)
		throw new Error(
			"Notebook retained state exceeds the storage limit; release large bindings or retain less data",
		);
	send({ kind: "done", state: emptyState(), stateBytes: encodedBytes });
}
