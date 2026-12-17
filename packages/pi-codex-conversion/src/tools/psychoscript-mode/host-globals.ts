import { inspect } from "node:util";
import { Host, Runtime, type Diagnostic, type Json } from "psychoscript";
import { formatCommandOutput } from "../code-mode/command-output.ts";
import {
	createAudioOutput,
	createContentOutput,
	omitAudioUrls,
} from "../code-mode/content-output.ts";
import type { CodeModeDelegateRuntime } from "../code-mode/delegate-runtime.ts";
import {
	formatCodeModeToolContract,
	isCodeModeToolListed,
} from "../code-mode/execution-prompt.ts";
import type { RuntimeCell } from "../code-mode/runtime-cell.ts";
import { codeModeGlobalName } from "../code-mode/tool-identity.ts";
import type {
	CodeModeToolDefinition,
	RuntimeContentItem,
} from "../code-mode/types.ts";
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
	readonly emitAudio: (value: unknown) => void;
	readonly emitContent: (value: unknown) => void;
	exited: boolean;
	inflight: number;
	nextCallSeq: number;
}

const IMAGE_DATA_URI_RE =
	/^data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i;
const MAX_COMMAND_OUTPUT_HINTS = 64;

export interface PsychoscriptRuntimeHost {
	readonly slots: Map<string, PsychoscriptCellSlot>;
	readonly delegate: CodeModeDelegateRuntime;
	readonly store: VmStore;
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
	commandOutputs: Map<string, boolean>,
): PsychoscriptCellSlot {
	const emitText = (value: unknown): void => {
		cell.emit([
			{
				type: "input_text",
				text: formatCellTextValue(value, commandOutputs),
			},
		]);
	};
	const emitImage = (value: unknown, detail?: unknown): void => {
		cell.emit([normalizeImageItem(value, detail)]);
	};
	const emitAudio = createAudioOutput(
		(url) => cell.emit([{ type: "input_audio", audio_url: url }]),
		(msg) => cell.emit([{ type: "input_text", text: msg }]),
	);
	const emitContent = createContentOutput(emitText, emitImage, emitAudio);
	return {
		cell,
		abortController: new AbortController(),
		tools,
		emitAudio,
		emitContent,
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
	let cachedStoreGen = host.store.generation;
	const syncStoreCache = () => {
		if (cachedStoreGen !== host.store.generation) {
			primitiveStoreCache.clear();
			cachedStoreGen = host.store.generation;
		}
	};

	return Runtime.make({
		typescript: options.typescript,
		globalObject: { name: "globalThis" },
		translate: {
			functions: "drop",
			promises: "await",
			arrayBuffers: "preserve",
		},
		limits: {
			maxValueDepth: 64,
		},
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
								if (
									textOutput &&
									result !== null &&
									typeof result === "object"
								) {
									const key = commandOutputKey(
										result as Record<string, unknown>,
									);
									if (key !== undefined) {
										if (commandOutputs.size >= MAX_COMMAND_OUTPUT_HINTS) {
											const oldest = commandOutputs.keys().next().value;
											if (oldest !== undefined) commandOutputs.delete(oldest);
										}
										commandOutputs.set(key, textOutput === "plain-command");
									}
								}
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
			image: Host.fn((args, call) => {
				const slot = resolveSlot(call.key);
				if (slot.exited) return;
				slot.cell.emit([normalizeImageItem(args[0], args[1])]);
			}),
			audio: Host.fn((args, call) => {
				const slot = resolveSlot(call.key);
				if (slot.exited) return;
				slot.emitAudio(args[0]);
			}),
			content: Host.fn((args, call) => {
				const slot = resolveSlot(call.key);
				if (slot.exited) return;
				slot.emitContent(args[0]);
			}),
			generatedImage: Host.fn((args, call) => {
				const slot = resolveSlot(call.key);
				if (slot.exited) return;
				const value = args[0];
				const obj =
					value !== null && typeof value === "object" && !Array.isArray(value)
						? (value as Record<string, unknown>)
						: undefined;
				const hint = obj?.["output_hint"];
				if (hint !== undefined && typeof hint !== "string") {
					throw new TypeError(
						"generatedImage expects an image result with an optional string output_hint",
					);
				}
				slot.cell.emit([normalizeImageItem(value, args[1])]);
				if (hint !== undefined) {
					slot.cell.emit([{ type: "input_text", text: omitAudioUrls(hint) }]);
				}
			}),
			notify: Host.fn((args, call) => {
				const slot = resolveSlot(call.key);
				if (slot.exited) return;
				const text = formatCellTextValue(args[0], commandOutputs);
				host.delegate.notifyDirect(slot.cell.id, text);
			}),
			store: Host.fn((args) => {
				syncStoreCache();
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
					host.store.set(key, undefined);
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
					host.store.get(key) !== undefined
				) {
					return;
				}
				const json = JSON.stringify(value);
				if (json === undefined) {
					primitiveStoreCache.delete(key);
					host.store.set(key, undefined);
					return;
				}
				host.store.set(key, json);
				if (isCacheablePrimitive)
					primitiveStoreCache.set(key, Object.is(value, -0) ? 0 : value);
				else primitiveStoreCache.delete(key);
			}),
			load: Host.fn((args) => {
				syncStoreCache();
				const key = args[0];
				if (typeof key !== "string" || !key) return undefined;
				const raw = host.store.get(key);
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

export function formatDiagnosticError(error: Diagnostic): string {
	const parts = [error.message || `${error.kind}`];
	if (error.suggestions?.length) {
		parts.push(`Suggestions: ${error.suggestions.join(", ")}`);
	}
	return parts.join("\n");
}

function commandOutputKey(value: Record<string, unknown>): string | undefined {
	if (typeof value["output"] !== "string") return undefined;
	if (
		!(
			"exit_code" in value ||
			"session_id" in value ||
			"wall_time_seconds" in value ||
			"chunk_id" in value
		)
	) {
		return undefined;
	}
	return `${value["output"]}\0${String(value["exit_code"] ?? "")}\0${String(value["session_id"] ?? "")}\0${String(value["chunk_id"] ?? "")}`;
}

function formatCellTextValue(
	value: unknown,
	commandOutputs: Map<string, boolean>,
): string {
	if (typeof value === "string") return omitAudioUrls(value);
	if (value !== null && typeof value === "object") {
		if (commandOutputs.size > 0 && !Array.isArray(value)) {
			const key = commandOutputKey(value as Record<string, unknown>);
			const plain = key !== undefined ? commandOutputs.get(key) : undefined;
			if (plain !== undefined) {
				return omitAudioUrls(
					formatCommandOutput(value as Record<string, unknown>, plain),
				);
			}
		}
		try {
			const encoded = JSON.stringify(value);
			if (encoded !== undefined) return omitAudioUrls(encoded);
		} catch {
			// Fall back to util.inspect below.
		}
	}
	if (value === undefined) return "undefined";
	if (
		typeof value === "number" ||
		typeof value === "boolean" ||
		typeof value === "bigint" ||
		value === null
	) {
		return String(value);
	}
	return omitAudioUrls(inspect(value, { depth: 4, breakLength: Infinity }));
}

function normalizeImageItem(
	value: unknown,
	explicitDetail?: unknown,
): RuntimeContentItem {
	const obj =
		value !== null && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: undefined;
	let url: string | undefined;
	let detailInput = explicitDetail;
	if (typeof value === "string") {
		url = value;
	} else if (obj && typeof obj["image_url"] === "string") {
		url = obj["image_url"];
		if (detailInput === undefined) detailInput = obj["detail"];
	} else if (
		obj &&
		obj["type"] === "image" &&
		typeof obj["data"] === "string"
	) {
		const data = obj["data"];
		const mime =
			obj["mimeType"] ?? obj["mime_type"] ?? "application/octet-stream";
		if (typeof mime !== "string") {
			throw new TypeError("image expects a string mimeType");
		}
		url = /^data:/i.test(data) ? data : `data:${mime};base64,${data}`;
		if (detailInput === undefined) {
			const meta =
				obj["_meta"] !== null &&
				typeof obj["_meta"] === "object" &&
				!Array.isArray(obj["_meta"])
					? (obj["_meta"] as Record<string, unknown>)
					: undefined;
			detailInput = meta?.["codex/imageDetail"];
		}
	}
	if (!url || !IMAGE_DATA_URI_RE.test(url)) {
		throw new TypeError(
			"image expects a base64 data URI string, { image_url, detail? }, or { type: 'image', data, mimeType }",
		);
	}
	if (
		detailInput !== undefined &&
		detailInput !== "auto" &&
		detailInput !== "low" &&
		detailInput !== "high" &&
		detailInput !== "original"
	) {
		throw new TypeError(
			'image detail must be "auto", "low", "high", or "original"',
		);
	}
	return {
		type: "input_image",
		image_url: url,
		detail: detailInput ?? "high",
	};
}
