import { Host, Runtime, type Json } from "psychoscript";
import {
	formatCellTextValue,
	rememberCommandOutput,
} from "../../shared/cell-text.ts";
import { NOTEBOOK_RUN } from "../../shared/notebook-session.ts";
import { createAudioOutput } from "../code-mode/content-output.ts";
import {
	CellMedia,
	cellRuntimeOptions,
	outputGlobals,
	visibleText,
} from "../../shared/psychoscript-runtime.ts";
import type { CodeModeDelegateRuntime } from "../code-mode/delegate-runtime.ts";
import {
	formatCodeModeToolContract,
	isCodeModeToolListed,
} from "../code-mode/execution-prompt.ts";
import type { RuntimeCell } from "../code-mode/runtime-cell.ts";
import { codeModeGlobalName } from "../code-mode/tool-identity.ts";
import type { CodeModeToolDefinition } from "../code-mode/types.ts";
import type { VmStore } from "../vm-mode/store.ts";

let warmupPromise: Promise<void> | undefined;

/** Warm Psychoscript's bytecode interpreter loop once per process. */
export function ensurePsychoscriptWarmup(): Promise<void> {
	warmupPromise ??= Runtime.warmup();
	return warmupPromise;
}

export interface PsychoscriptToolCatalog {
	byPath: Map<string, CodeModeToolDefinition>;
	namespaceKeys: Map<string, string[]>;
	allToolsJson: Json;
}

export interface PsychoscriptCellSlot {
	readonly cell: RuntimeCell;
	readonly abortController: AbortController;
	readonly tools: PsychoscriptToolCatalog;
	readonly media: CellMedia;
	exited: boolean;
	inflight: number;
	nextCallSeq: number;
}

export interface PsychoscriptRuntimeHost {
	readonly slots: Map<string, PsychoscriptCellSlot>;
	readonly delegate: CodeModeDelegateRuntime;
	currentStore(): VmStore;
	currentTools(): PsychoscriptToolCatalog;
}

export function buildToolCatalog(
	tools: readonly CodeModeToolDefinition[],
): PsychoscriptToolCatalog {
	const byPath = new Map<string, CodeModeToolDefinition>();
	const children = new Map<string, Set<string>>();
	const addChild = (parent: string, key: string) => {
		let set = children.get(parent);
		if (!set) {
			set = new Set();
			children.set(parent, set);
		}
		set.add(key);
	};
	const listed: Array<{ name: string; description: string }> = [];
	for (const tool of tools) {
		const exposed = codeModeGlobalName(tool.name);
		byPath.set(exposed, tool);
		const parts = exposed.split(".");
		for (let i = 0; i < parts.length; i++) {
			const parent = i === 0 ? "" : parts.slice(0, i).join(".");
			addChild(parent, parts[i]!);
		}
		if (isCodeModeToolListed(tool)) {
			listed.push({
				name: exposed,
				description: formatCodeModeToolContract(tool),
			});
		}
	}
	const namespaceKeys = new Map<string, string[]>();
	for (const [parent, keys] of children) {
		namespaceKeys.set(parent, [...keys]);
	}
	return { byPath, namespaceKeys, allToolsJson: listed };
}

export function createCellSlot(
	cell: RuntimeCell,
	tools: PsychoscriptToolCatalog,
): PsychoscriptCellSlot {
	const media = new CellMedia({
		host: "pi",
		text: (value) =>
			cell.emit([{ type: "input_text", text: visibleText(value) }]),
		image: ({ url, detail }) =>
			cell.emit([{ type: "input_image", image_url: url, detail }]),
		audio: createAudioOutput(
			(url) => cell.emit([{ type: "input_audio", audio_url: url }]),
			(text) => cell.emit([{ type: "input_text", text }]),
		),
	});
	return {
		cell,
		abortController: new AbortController(),
		tools,
		media,
		exited: false,
		inflight: 0,
		nextCallSeq: 0,
	};
}

export function createPsychoscriptRuntime(
	host: PsychoscriptRuntimeHost,
	options: { typescript: boolean; commandOutputs: Map<string, boolean> },
): Runtime.Runtime {
	const commandOutputs = options.commandOutputs;
	const resolveSlot = (callKey: string): PsychoscriptCellSlot => {
		const colon = callKey.lastIndexOf(":");
		if (colon > 0) {
			const runId = callKey.slice(0, colon);
			if (runId === NOTEBOOK_RUN)
				throw Host.fail(
					"NotebookLoading",
					"The notebook only declares things while it loads. Call this from a function",
				);
			const slot = host.slots.get(runId);
			if (slot) return slot;
		}
		if (host.slots.size === 1) {
			return host.slots.values().next().value!;
		}
		throw Host.fail("NoActiveCell", "No active exec cell for host call");
	};

	const emitTextArgs = (
		slot: PsychoscriptCellSlot,
		args: readonly unknown[],
	): void => {
		if (slot.exited || args.length === 0) return;
		const text =
			args.length === 1
				? formatCellTextValue(args[0], commandOutputs)
				: args.map((arg) => formatCellTextValue(arg, commandOutputs)).join(" ");
		slot.cell.emit([{ type: "input_text", text }]);
	};

	const consoleMethod = (prefix?: string) =>
		Host.fn((args, call) => {
			const slot = resolveSlot(call.key);
			if (slot.exited) return;
			const body = args
				.map((arg) => formatCellTextValue(arg, commandOutputs))
				.join(" ");
			slot.cell.emit([
				{ type: "input_text", text: prefix ? `${prefix}${body}` : body },
			]);
		});

	const primitiveStoreCache = new Map<
		string,
		string | number | boolean | null
	>();
	let cachedStore = host.currentStore();
	let cachedGeneration = cachedStore.generation;
	const currentStore = () => {
		const store = host.currentStore();
		if (store !== cachedStore || store.generation !== cachedGeneration) {
			primitiveStoreCache.clear();
			cachedStore = store;
			cachedGeneration = store.generation;
		}
		return store;
	};

	return Runtime.make({
		typescript: options.typescript,
		...cellRuntimeOptions,
		globals: () => ({
			tools: Host.namespace({
				keys: (path) => {
					const catalog = host.currentTools();
					return catalog.namespaceKeys.get(path.join(".")) ?? [];
				},
				resolve: (path) => {
					const fullPath = path.join(".");
					const catalog = host.currentTools();
					const tool = catalog.byPath.get(fullPath);
					if (!tool) {
						const parentPath = path.slice(0, -1).join(".");
						const siblings = catalog.namespaceKeys.get(parentPath) ?? [];
						return Host.missing(
							`Unknown tool: tools.${fullPath}`,
							siblings
								.slice(0, 8)
								.map((s) =>
									parentPath ? `tools.${parentPath}.${s}` : `tools.${s}`,
								),
						);
					}
					const textOutput = "textOutput" in tool ? tool.textOutput : undefined;
					return Host.fn(
						async (args, call) => {
							const slot = resolveSlot(call.key);
							if (slot.exited) return undefined;
							const reqNum = ++slot.nextCallSeq;
							slot.inflight++;
							try {
								const result = await host.delegate.invokeDirect(
									slot.cell.id,
									reqNum,
									tool.name,
									args[0],
								);
								if (textOutput)
									rememberCommandOutput(
										commandOutputs,
										result,
										textOutput === "plain-command",
									);
								return result;
							} finally {
								slot.inflight--;
							}
						},
						{ type: "async" },
					);
				},
			}),
			text: Host.fn((args, call) => {
				emitTextArgs(resolveSlot(call.key), args);
			}),
			...outputGlobals(Host, (key) => {
				const slot = resolveSlot(key);
				return slot.exited ? undefined : slot.media;
			}),
			notify: Host.fn((args, call) => {
				const slot = resolveSlot(call.key);
				if (slot.exited) return;
				const text = formatCellTextValue(args[0], commandOutputs);
				host.delegate.notifyDirect(slot.cell.id, text);
			}),
			store: Host.fn((args) => {
				const store = currentStore();
				const key = args[0];
				if (typeof key !== "string" || !key) {
					throw Host.fail(
						"TypeError",
						"store(key, value) requires a non-empty string key",
					);
				}
				const value = args[1];
				if (value === undefined) {
					primitiveStoreCache.delete(key);
					store.set(key, undefined);
					return;
				}
				const isCacheablePrimitive =
					value === null ||
					typeof value === "string" ||
					typeof value === "boolean" ||
					(typeof value === "number" && Number.isFinite(value));
				if (
					isCacheablePrimitive &&
					primitiveStoreCache.has(key) &&
					Object.is(primitiveStoreCache.get(key), value) &&
					store.get(key) !== undefined
				) {
					return;
				}
				const json = JSON.stringify(value);
				if (json === undefined) {
					primitiveStoreCache.delete(key);
					store.set(key, undefined);
					return;
				}
				store.set(key, json);
				if (isCacheablePrimitive)
					primitiveStoreCache.set(key, Object.is(value, -0) ? 0 : value);
				else primitiveStoreCache.delete(key);
			}),
			load: Host.fn((args) => {
				const store = currentStore();
				const key = args[0];
				if (typeof key !== "string" || !key) return undefined;
				const raw = store.get(key);
				if (raw === undefined) {
					primitiveStoreCache.delete(key);
					return undefined;
				}
				if (primitiveStoreCache.has(key)) return primitiveStoreCache.get(key);
				const parsed: unknown = JSON.parse(raw);
				if (
					parsed === null ||
					typeof parsed === "string" ||
					typeof parsed === "boolean" ||
					(typeof parsed === "number" && Number.isFinite(parsed))
				) {
					primitiveStoreCache.set(key, Object.is(parsed, -0) ? 0 : parsed);
				}
				return parsed;
			}),
			exit: Host.fn((_args, call) => {
				const slot = resolveSlot(call.key);
				slot.exited = true;
				slot.abortController.abort();
				throw Host.fail("Exit", "__PCC_EXIT__");
			}),
			console: {
				log: consoleMethod(),
				info: consoleMethod(),
				debug: consoleMethod(),
				warn: consoleMethod("[warn] "),
				error: consoleMethod("[error] "),
			},
		}),
	});
}
