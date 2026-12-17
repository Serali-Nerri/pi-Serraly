import {
	compactState,
	ownersOfNode,
	remapPortableState,
} from "./portable-state-operations.ts";
export {
	forkPortableState,
	checkpointRoots,
	mergeState,
	compactState,
	clonePortableStateShallow,
	samePortableState,
} from "./portable-state-operations.ts";
import { randomBytes } from "node:crypto";
import { deserialize } from "node:v8";
import { inspect, types } from "node:util";

export type PortableValue =
	| null
	| undefined
	| string
	| number
	| boolean
	| bigint
	| { ref: string };
export type PortableNode =
	| {
			kind: "object";
			nullPrototype: boolean;
			properties: Record<string, PortableValue>;
	  }
	| {
			kind: "array";
			length: number;
			properties: Record<string, PortableValue>;
			elements?: PortableValue[] | undefined;
	  }
	| { kind: "map"; entries: [PortableValue, PortableValue][] }
	| { kind: "set"; entries: PortableValue[] }
	| { kind: "binary"; bytes: Uint8Array; raw?: true | undefined }
	| { kind: "date"; time: number }
	| { kind: "regexp"; source: string; flags: string; lastIndex: number }
	| {
			kind: "view";
			constructor: string;
			buffer: PortableValue;
			byteOffset: number;
			length: number;
	  }
	| { kind: "recipe"; name: string; properties: Record<string, PortableValue> }
	| {
			kind: "checkpoint";
			snapshot: string;
			restore: string;
			data: PortableValue;
	  }
	| {
			kind: "module";
			specifier: string;
			imported: string;
			attributes?: Record<string, string> | undefined;
	  };

export interface BindingRecipe {
	name: string;
	kind: string;
	declaration: string;
	source?: string | undefined;
	references?: string[] | undefined;
	module?:
		| {
				specifier: string;
				imported: string;
				attributes?: Record<string, string> | undefined;
		  }
		| undefined;
	hook?: "startup" | "tool_result" | undefined;
	checkpoint?: { snapshot: string; restore: string } | undefined;
}

export interface PortableCapture {
	state: PortableState;
	skipped: { name: string; reason: string }[];
}

export class CheckpointRestoreError extends Error {
	readonly bindings: string[];
	constructor(message: string, bindings: string[]) {
		super(message);
		this.bindings = bindings;
	}
}

export interface PortableState {
	version: 1;
	roots: Record<string, PortableValue>;
	nodes: Record<string, PortableNode>;
	bindings: Record<string, BindingRecipe>;
	pins: string[];
	imports: string[];
}

export function emptyState(): PortableState {
	return {
		version: 1,
		roots: {},
		nodes: {},
		bindings: {},
		pins: [],
		imports: [],
	};
}

const VIEW_CONSTRUCTORS = [
	Int8Array,
	Uint8Array,
	Uint8ClampedArray,
	Int16Array,
	Uint16Array,
	Int32Array,
	Uint32Array,
	Float32Array,
	Float64Array,
	BigInt64Array,
	BigUint64Array,
	DataView,
	Buffer,
] as const;

const DECODE_VIEW_CONSTRUCTORS: Record<
	string,
	new (buffer: ArrayBuffer, offset: number, length: number) => ArrayBufferView
> = {
	Int8Array,
	Uint8Array,
	Uint8ClampedArray,
	Int16Array,
	Uint16Array,
	Int32Array,
	Uint32Array,
	Float32Array,
	Float64Array,
	BigInt64Array,
	BigUint64Array,
	DataView,
};

const INSPECT_STRUCTURE_OPTIONS = {
	maxArrayLength: 0,
	depth: 0,
	customInspect: false,
	colors: false,
	showHidden: true,
	compact: true,
	breakLength: Number.POSITIVE_INFINITY,
} as const;

function isPrimitivePortable(
	value: unknown,
): value is null | undefined | string | number | boolean | bigint {
	if (value === null || value === undefined) return true;
	const kind = typeof value;
	return (
		kind === "string" ||
		kind === "number" ||
		kind === "boolean" ||
		kind === "bigint"
	);
}

function setPortableProp(
	target: Record<string, PortableValue>,
	key: string,
	value: PortableValue,
): void {
	if (key === "__proto__") {
		Object.defineProperty(target, key, {
			value,
			enumerable: true,
			writable: true,
			configurable: true,
		});
	} else {
		target[key] = value;
	}
}

function hasExtraTypedArrayProperties(
	value: ArrayBufferView,
	constructorName: string,
	bytesPerElement: number,
	length: number,
	isBuffer: boolean,
): boolean {
	if (types.isDataView(value))
		return Object.getOwnPropertyNames(value).length !== 0;
	if (length <= 64) return Object.getOwnPropertyNames(value).length !== length;
	const expected = isBuffer
		? `Buffer(${length}) [Uint8Array] [ ... ${length} more items, [BYTES_PER_ELEMENT]: 1, [length]: ${length}, [byteLength]: ${value.byteLength}, [byteOffset]: ${value.byteOffset}, [buffer]: ArrayBuffer { [byteLength]: ${value.buffer.byteLength} }, parent: [Getter], offset: [Getter] ]`
		: `${constructorName}(${length}) [ ... ${length} more items, [BYTES_PER_ELEMENT]: ${bytesPerElement}, [length]: ${length}, [byteLength]: ${value.byteLength}, [byteOffset]: ${value.byteOffset}, [buffer]: ArrayBuffer { [byteLength]: ${value.buffer.byteLength} } ]`;
	if (inspect(value, INSPECT_STRUCTURE_OPTIONS) === expected) return false;
	return Object.getOwnPropertyNames(value).length !== length;
}

function hasExtraArrayProperties(value: unknown[]): boolean {
	const len = value.length;
	if (len === 0) return Object.getOwnPropertyNames(value).length !== 1;
	if (len <= 64) return false;
	const expected = `[ ... ${len} more items, [length]: ${len} ]`;
	return inspect(value, INSPECT_STRUCTURE_OPTIONS) !== expected;
}

/** IDs survive worker restoration so a mutation of an aliased object has one merge owner. */
export class PortableGraph {
	private readonly realmPrototypes = new Map<string, Set<object>>();
	private readonly realmConstructors = new Map<string, Function>();
	private readonly idPrefix = randomBytes(6).toString("base64url");
	private nextNodeId = 0;
	private hasAnyModule = false;
	private objectPrototypes: Set<object> | undefined;
	private arrayPrototypes: Set<object> | undefined;

	/** Register trusted intrinsics before user code can shadow realm globals. */
	registerRealm(intrinsics: Record<string, Function>): void {
		for (const [name, constructor] of Object.entries(intrinsics)) {
			if (typeof constructor !== "function")
				throw new Error(`Invalid TS realm intrinsic ${name}`);
			this.realmConstructors.set(name, constructor);
			const prototypes = this.realmPrototypes.get(name) ?? new Set<object>();
			prototypes.add(constructor.prototype);
			this.realmPrototypes.set(name, prototypes);
		}
		this.objectPrototypes = this.realmPrototypes.get("Object");
		this.arrayPrototypes = this.realmPrototypes.get("Array");
	}

	private nextId(): string {
		return `${this.idPrefix}:${++this.nextNodeId}`;
	}

	private create<T>(name: string, fallback: Function, args: unknown[]): T {
		return Reflect.construct(
			this.realmConstructors.get(name) ?? fallback,
			args,
		) as T;
	}

	private hasPrototype(
		value: object,
		name: string,
		hostPrototype: object,
	): boolean {
		const prototype: unknown = Object.getPrototypeOf(value);
		return (
			prototype === hostPrototype ||
			(typeof prototype === "object" &&
				prototype !== null &&
				this.realmPrototypes.get(name)?.has(prototype) === true)
		);
	}

	private readonly identities = new WeakMap<object, string>();
	private readonly bufferIdentities = new WeakMap<object, string>();
	private readonly recipes = new WeakMap<
		object,
		{
			name: string;
			descriptors: Map<PropertyKey, PropertyDescriptor>;
			prototypeDescriptors?: Map<PropertyKey, PropertyDescriptor> | undefined;
		}
	>();
	private readonly modules = new WeakMap<
		object,
		Extract<PortableNode, { kind: "module" }>
	>();
	private checkpoints = new Map<
		object,
		{ snapshot: string; restore: string; data: unknown }
	>();
	private liveOnlyHint: string | undefined;

	/** Snapshot current values once, before the graph's per-root portability probes. */
	async prepareCheckpoints(
		values: Record<string, unknown>,
		bindings: Record<string, BindingRecipe>,
	): Promise<void> {
		this.checkpoints = new Map();
		for (const [name, binding] of Object.entries(bindings)) {
			if (!binding.checkpoint) continue;
			const value = values[name];
			if (
				(typeof value !== "object" || value === null) &&
				typeof value !== "function"
			)
				throw new Error(`TS checkpoint ${name} requires an object or function`);
			const previous = this.checkpoints.get(value);
			if (previous) {
				if (
					previous.snapshot !== binding.checkpoint.snapshot ||
					previous.restore !== binding.checkpoint.restore
				)
					throw new Error(
						`TS checkpoint ${name} aliases an object with different checkpoint helpers`,
					);
				continue;
			}
			const snapshot = values[binding.checkpoint.snapshot];
			const restore = values[binding.checkpoint.restore];
			if (typeof snapshot !== "function" || typeof restore !== "function")
				throw new Error(
					`TS checkpoint ${name} requires available snapshot and restore helpers`,
				);
			try {
				this.checkpoints.set(value, {
					...binding.checkpoint,
					data: await snapshot(value),
				});
			} catch (cause) {
				throw new Error(
					`TS snapshot ${name} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
				);
			}
		}
	}

	/** Live execution is unrestricted; durability captures only independently restorable roots. */
	capture(
		values: Record<string, unknown>,
		bindings: Record<string, BindingRecipe>,
		pins: string[],
		imports: string[] = [],
	): PortableCapture {
		const skipped = new Map<string, string>();
		for (const [name, binding] of Object.entries(bindings))
			if (binding.kind !== "type" && !Object.hasOwn(values, name))
				skipped.set(name, "runtime value unavailable for capture");
		const hint = this.liveOnlyHint;
		this.liveOnlyHint = undefined;
		let hintedFailure: { name: string; reason: string } | undefined;
		// Most heaps are fully portable. Traverse their shared graph once; only
		// live-only heaps need per-root probes and dependency exclusion below.
		if (!skipped.size) {
			// A prior failure only changes probe order: nested mutations can make
			// that root portable again, so always inspect its current graph.
			if (hint && Object.hasOwn(values, hint)) {
				try {
					this.encode({ [hint]: values[hint] }, bindings, pins, imports);
				} catch (error) {
					hintedFailure = {
						name: hint,
						reason: error instanceof Error ? error.message : String(error),
					};
				}
			}
			if (!hintedFailure) {
				try {
					return {
						state: this.encode(values, bindings, pins, imports),
						skipped: [],
					};
				} catch {
					/* Per-root probes report every live-only value and dependant. */
				}
			}
		}
		// Single-pass shared-node encoding: each portable root populates the shared
		// node table once, rolling back only nodes added by a failing root.
		const state = emptyState();
		state.imports = imports;
		let hasRecipeOrCheckpointNodes = false;
		const rootNames = Object.keys(values);
		for (let i = 0; i < rootNames.length; i++) {
			const name = rootNames[i]!;
			if (hintedFailure?.name === name) {
				skipped.set(name, hintedFailure.reason);
				this.liveOnlyHint ??= name;
				continue;
			}
			const addedNodes: string[] = [];
			try {
				const encoded = this.encodeInto(
					values[name],
					name,
					state.nodes,
					bindings,
					addedNodes,
				);
				setPortableProp(state.roots, name, encoded);
				if (!hasRecipeOrCheckpointNodes) {
					for (let j = 0; j < addedNodes.length; j++) {
						const kind = state.nodes[addedNodes[j]!]?.kind;
						if (kind === "recipe" || kind === "checkpoint") {
							hasRecipeOrCheckpointNodes = true;
							break;
						}
					}
				}
			} catch (error) {
				for (let j = 0; j < addedNodes.length; j++) {
					delete state.nodes[addedNodes[j]!];
				}
				skipped.set(
					name,
					error instanceof Error ? error.message : String(error),
				);
				this.liveOnlyHint ??= name;
			}
		}
		// A portable recipe cannot restore if one of its retained lexical dependencies cannot.
		let droppedAfterEncode = false;
		let changed = true;
		while (changed) {
			changed = false;
			for (const [name, binding] of Object.entries(bindings)) {
				if (skipped.has(name)) continue;
				const dependency = bindingDependencies(binding).find((reference) =>
					skipped.has(reference),
				);
				if (dependency) {
					skipped.set(name, `requires live-only binding ${dependency}`);
					changed = true;
					droppedAfterEncode = true;
					continue;
				}
				if (!hasRecipeOrCheckpointNodes || !Object.hasOwn(state.roots, name))
					continue;
				const reason = findSkippedNodeDependency(
					state.roots[name],
					state.nodes,
					skipped,
				);
				if (reason) {
					skipped.set(name, reason);
					changed = true;
					droppedAfterEncode = true;
				}
			}
		}
		const retainedBindings: Record<string, BindingRecipe> = {};
		for (const [name, binding] of Object.entries(bindings)) {
			if (!skipped.has(name)) retainedBindings[name] = binding;
		}
		state.bindings = retainedBindings;
		state.pins = pins.filter((name) => !skipped.has(name));
		if (droppedAfterEncode) {
			for (const name of skipped.keys()) delete state.roots[name];
			compactState(state);
		}
		return {
			state,
			skipped: [...skipped].map(([name, reason]) => ({ name, reason })),
		};
	}

	registerRecipe(value: unknown, name: string): void {
		if (typeof value === "function") {
			const prototype: unknown = Reflect.get(value, "prototype");
			this.recipes.set(value, {
				name,
				descriptors: descriptors(value),
				...(typeof prototype === "object" && prototype !== null
					? { prototypeDescriptors: descriptors(prototype) }
					: {}),
			});
		}
	}
	registerModule(
		value: unknown,
		specifier: string,
		imported: string,
		attributes?: Record<string, string>,
	): void {
		if (
			(typeof value === "object" && value !== null) ||
			typeof value === "function"
		) {
			this.hasAnyModule = true;
			this.modules.set(value, {
				kind: "module",
				specifier,
				imported,
				...(attributes ? { attributes } : {}),
			});
		}
	}

	encode(
		values: Record<string, unknown>,
		bindings: Record<string, BindingRecipe>,
		pins: string[],
		imports: string[] = [],
	): PortableState {
		const state = emptyState();
		state.bindings = bindings;
		state.pins = pins;
		state.imports = imports;
		for (const name in values) {
			if (!Object.hasOwn(values, name)) continue;
			const encoded = this.encodeInto(
				values[name],
				name,
				state.nodes,
				bindings,
			);
			setPortableProp(state.roots, name, encoded);
		}
		return state;
	}

	private encodeInto(
		rootValue: unknown,
		rootPath: string,
		nodes: Record<string, PortableNode>,
		bindings: Record<string, BindingRecipe>,
		addedNodes?: string[],
	): PortableValue {
		const recordNode = (id: string, node: PortableNode): void => {
			if (addedNodes && !Object.hasOwn(nodes, id)) addedNodes.push(id);
			nodes[id] = node;
		};
		const visit = (value: unknown, path: string): PortableValue => {
			if (isPrimitivePortable(value)) return value;
			const valueType = typeof value;
			if (valueType !== "object" && valueType !== "function")
				throw new Error(
					`${path}: ${valueType} values cannot transfer; store plain data instead`,
				);
			const obj = value as object;
			let id = this.identities.get(obj);
			if (id === undefined) {
				id = this.nextId();
				this.identities.set(obj, id);
			} else if (Object.hasOwn(nodes, id)) {
				return { ref: id };
			}
			const checkpoint = this.checkpoints.size
				? this.checkpoints.get(obj)
				: undefined;
			if (checkpoint) {
				// Snapshot data must be ordinary portable data, never a path back to a live handle.
				const registered = this.checkpoints;
				this.checkpoints = new Map();
				try {
					const data = this.encode({ data: checkpoint.data }, bindings, [], []);
					for (const object of registered.keys()) {
						const liveId = this.identities.get(object);
						if (liveId && Object.hasOwn(data.nodes, liveId))
							throw new Error(
								`${path}: snapshot data contains a registered live object; return its data instead`,
							);
					}
					// Snapshots are by-value payloads, not fresh live identities on every capture.
					// Stable local IDs let unchanged captures merge across independent sessions.
					const payload = remapPortableState(
						data,
						(index) => `${id}:snapshot:${index}`,
					);
					for (const nodeId in payload.nodes) {
						if (Object.hasOwn(payload.nodes, nodeId))
							recordNode(nodeId, payload.nodes[nodeId]!);
					}
					recordNode(id, {
						kind: "checkpoint",
						snapshot: checkpoint.snapshot,
						restore: checkpoint.restore,
						data: payload.roots["data"],
					});
				} finally {
					this.checkpoints = registered;
				}
				return { ref: id };
			}
			const module = this.hasAnyModule ? this.modules.get(obj) : undefined;
			if (module) {
				recordNode(id, module);
				return { ref: id };
			}
			if (valueType === "function") {
				const recipe = this.recipes.get(obj);
				if (!recipe)
					throw new Error(
						`${path}: function has no portable top-level recipe (captured closures cannot transfer); define a self-contained top-level function or store its data explicitly`,
					);
				const prototype: unknown = Reflect.get(obj, "prototype");
				if (
					!sameDescriptors(obj, recipe.descriptors, true) ||
					(recipe.prototypeDescriptors &&
						(typeof prototype !== "object" ||
							prototype === null ||
							!sameDescriptors(prototype, recipe.prototypeDescriptors)))
				)
					throw new Error(
						`${path}: mutated standard function properties/prototype cannot transfer; store this data in a separate binding`,
					);
				const properties: Record<string, PortableValue> = {};
				recordNode(id, { kind: "recipe", name: recipe.name, properties });
				for (const key of Reflect.ownKeys(obj)) {
					if (recipe.descriptors.has(key)) continue;
					const descriptor = Object.getOwnPropertyDescriptor(obj, key);
					if (
						typeof key !== "string" ||
						!descriptor ||
						!("value" in descriptor) ||
						!descriptor.writable ||
						!descriptor.enumerable ||
						!descriptor.configurable
					)
						throw new Error(
							`${path}.${String(key)}: function accessors/nonstandard descriptors cannot transfer`,
						);
					const propVal = descriptor.value;
					setPortableProp(
						properties,
						key,
						isPrimitivePortable(propVal)
							? propVal
							: visit(propVal, `${path}.${key}`),
					);
				}
				return { ref: id };
			}
			if (!Object.isExtensible(obj))
				throw new Error(
					`${path}: frozen/sealed objects cannot transfer yet; retain ordinary data instead`,
				);
			if (Array.isArray(obj)) {
				const proto: unknown = Object.getPrototypeOf(obj);
				if (
					proto !== Array.prototype &&
					!(
						typeof proto === "object" &&
						proto !== null &&
						this.arrayPrototypes?.has(proto) === true
					)
				)
					throw new Error(
						`${path}: ${obj.constructor?.name ?? "custom"} instances/live handles cannot transfer; retain plain data or an exact module import`,
					);
				if (Object.getOwnPropertySymbols(obj).length)
					throw new Error(`${path}: symbol properties cannot transfer`);
				const len = obj.length;
				if (!hasExtraArrayProperties(obj)) {
					const elements: PortableValue[] = [];
					elements.length = len;
					// Install the final array node directly as cycle placeholder.
					recordNode(id, {
						kind: "array",
						length: len,
						properties: {},
						elements,
					});
					let dense = true;
					for (let i = 0; i < len; i++) {
						const descriptor = Object.getOwnPropertyDescriptor(obj, i);
						if (!descriptor) {
							dense = false;
							break;
						}
						if (
							!("value" in descriptor) ||
							!descriptor.writable ||
							!descriptor.enumerable ||
							!descriptor.configurable
						)
							throw new Error(
								`${path}.${i}: accessors/nonstandard descriptors cannot transfer; store plain data`,
							);
						const item = descriptor.value;
						elements[i] = isPrimitivePortable(item)
							? item
							: visit(item, `${path}.${i}`);
					}
					if (dense) {
						// Small arrays (<= 64) still need a check for non-index string properties.
						if (
							len > 64 ||
							Object.getOwnPropertyNames(obj).length === len + 1
						) {
							return { ref: id };
						}
					}
				}
				const properties: Record<string, PortableValue> = {};
				recordNode(id, { kind: "array", length: len, properties });
				const keys = Object.getOwnPropertyNames(obj);
				for (let i = 0; i < keys.length; i++) {
					const key = keys[i]!;
					if (key === "length") continue;
					const descriptor = Object.getOwnPropertyDescriptor(obj, key);
					if (
						!descriptor ||
						!("value" in descriptor) ||
						!descriptor.writable ||
						!descriptor.enumerable ||
						!descriptor.configurable
					)
						throw new Error(
							`${path}.${key}: accessors/nonstandard descriptors cannot transfer; store plain data`,
						);
					const item = descriptor.value;
					setPortableProp(
						properties,
						key,
						isPrimitivePortable(item) ? item : visit(item, `${path}.${key}`),
					);
				}
				return { ref: id };
			}
			const prototype: unknown = Object.getPrototypeOf(obj);
			const isPlainProto =
				prototype === Object.prototype ||
				prototype === null ||
				(typeof prototype === "object" &&
					this.objectPrototypes?.has(prototype) === true);
			const isMap = types.isMap(obj);
			const isSet = !isMap && types.isSet(obj);
			const isDate = !isMap && !isSet && types.isDate(obj);
			const isRegExp = !isMap && !isSet && !isDate && types.isRegExp(obj);
			const isArrayBuffer =
				!isMap && !isSet && !isDate && !isRegExp && types.isArrayBuffer(obj);
			if (isMap || isSet || isDate || isRegExp || isArrayBuffer) {
				const Constructor = isMap
					? Map
					: isSet
						? Set
						: isDate
							? Date
							: isRegExp
								? RegExp
								: ArrayBuffer;
				if (!this.hasPrototype(obj, Constructor.name, Constructor.prototype))
					throw new Error(
						`${path}: custom built-in subclasses cannot transfer; store ordinary built-in values`,
					);
				const ownKeys = Reflect.ownKeys(obj);
				if (
					ownKeys.length > (isRegExp ? 1 : 0) ||
					(ownKeys.length === 1 && !(isRegExp && ownKeys[0] === "lastIndex"))
				)
					throw new Error(
						`${path}: extra properties on built-in values cannot transfer; store them separately`,
					);
				if (isMap) {
					const entries: [PortableValue, PortableValue][] = [];
					recordNode(id, { kind: "map", entries });
					let i = 0;
					for (const [key, item] of obj) {
						entries.push([
							isPrimitivePortable(key) ? key : visit(key, `${path}.key${i}`),
							isPrimitivePortable(item)
								? item
								: visit(item, `${path}.value${i}`),
						]);
						i++;
					}
				} else if (isSet) {
					const entries: PortableValue[] = [];
					recordNode(id, { kind: "set", entries });
					let i = 0;
					for (const item of obj) {
						entries.push(
							isPrimitivePortable(item) ? item : visit(item, `${path}[${i}]`),
						);
						i++;
					}
				} else if (isDate) {
					recordNode(id, { kind: "date", time: obj.getTime() });
				} else if (isRegExp) {
					recordNode(id, {
						kind: "regexp",
						source: obj.source,
						flags: obj.flags,
						lastIndex: obj.lastIndex,
					});
				} else if (types.isArrayBuffer(obj)) {
					if (obj.resizable)
						throw new Error(
							`${path}: resizable buffers cannot transfer; use a fixed ArrayBuffer`,
						);
					recordNode(id, {
						kind: "binary",
						bytes: new Uint8Array(obj).slice(),
						raw: true,
					});
				}
				return { ref: id };
			}
			if (ArrayBuffer.isView(obj)) {
				if (!types.isArrayBuffer(obj.buffer))
					throw new Error(`${path}: shared buffers cannot transfer safely`);
				const Constructor = VIEW_CONSTRUCTORS.find((candidate) =>
					this.hasPrototype(obj, candidate.name, candidate.prototype),
				);
				if (!Constructor)
					throw new Error(
						`${path}: custom typed-array subclasses cannot transfer`,
					);
				const bytes: unknown = Reflect.get(Constructor, "BYTES_PER_ELEMENT");
				const bpe = typeof bytes === "number" ? bytes : 1;
				const length = types.isDataView(obj)
					? obj.byteLength
					: typeof bytes === "number"
						? obj.byteLength / bytes
						: 0;
				const isBuffer = Buffer.isBuffer(obj);
				if (
					hasExtraTypedArrayProperties(
						obj,
						Constructor.name,
						bpe,
						length,
						isBuffer,
					)
				)
					throw new Error(
						`${path}: extra typed-array properties cannot transfer`,
					);
				if (Object.getOwnPropertySymbols(obj).length)
					throw new Error(`${path}: symbol properties cannot transfer`);
				if (isBuffer) {
					let bufId = this.bufferIdentities.get(obj);
					if (bufId === undefined) {
						bufId = this.nextId();
						this.bufferIdentities.set(obj, bufId);
					}
					recordNode(bufId, {
						kind: "binary",
						bytes: new Uint8Array(
							obj.buffer,
							obj.byteOffset,
							obj.byteLength,
						).slice(),
						raw: true,
					});
					recordNode(id, {
						kind: "view",
						constructor: "Buffer",
						buffer: { ref: bufId },
						byteOffset: 0,
						length,
					});
				} else {
					recordNode(id, {
						kind: "view",
						constructor: Constructor.name,
						buffer: visit(obj.buffer, `${path}.buffer`),
						byteOffset: obj.byteOffset,
						length,
					});
				}
				return { ref: id };
			}
			if (!isPlainProto)
				throw new Error(
					`${path}: ${(obj as { constructor?: { name?: string } }).constructor?.name ?? "custom"} instances/live handles cannot transfer; retain plain data or an exact module import`,
				);
			if (Object.getOwnPropertySymbols(obj).length)
				throw new Error(`${path}: symbol properties cannot transfer`);
			const properties: Record<string, PortableValue> = {};
			recordNode(id, {
				kind: "object",
				nullPrototype: prototype === null,
				properties,
			});
			const keys = Object.getOwnPropertyNames(obj);
			for (let i = 0; i < keys.length; i++) {
				const key = keys[i]!;
				const descriptor = Object.getOwnPropertyDescriptor(obj, key);
				if (
					!descriptor ||
					!("value" in descriptor) ||
					!descriptor.writable ||
					!descriptor.enumerable ||
					!descriptor.configurable
				)
					throw new Error(
						`${path}.${key}: accessors/nonstandard descriptors cannot transfer; store plain data`,
					);
				const item = descriptor.value;
				setPortableProp(
					properties,
					key,
					isPrimitivePortable(item) ? item : visit(item, `${path}.${key}`),
				);
			}
			return { ref: id };
		};
		return visit(rootValue, rootPath);
	}

	decode(
		state: PortableState,
		resolveRecipe: (name: string) => unknown,
		resolveModule: (
			node: Extract<PortableNode, { kind: "module" }>,
		) => unknown = () => {
			throw new Error("Module recipe resolver unavailable");
		},
	): {
		values: Record<string, unknown>;
		restoreCheckpoints(resolve: (name: string) => unknown): Promise<void>;
	} {
		const objects = new Map<string, unknown>();
		const viewIds: string[] = [];
		for (const id in state.nodes) {
			if (!Object.hasOwn(state.nodes, id)) continue;
			const node = state.nodes[id]!;
			let value: unknown;
			switch (node.kind) {
				case "array":
					value = this.create("Array", Array, [node.length]);
					break;
				case "object":
					value = node.nullPrototype
						? Object.create(null)
						: this.create("Object", Object, []);
					break;
				case "map":
					value = this.create("Map", Map, []);
					break;
				case "set":
					value = this.create("Set", Set, []);
					break;
				case "binary": {
					if (node.raw) {
						const buffer = this.create<ArrayBuffer>(
							"ArrayBuffer",
							ArrayBuffer,
							[node.bytes.byteLength],
						);
						new Uint8Array(buffer).set(node.bytes);
						value = buffer;
					} else {
						const decoded: unknown = deserialize(node.bytes);
						if (!types.isArrayBuffer(decoded))
							throw new Error("Invalid TS binary buffer");
						const buffer = this.create<ArrayBuffer>(
							"ArrayBuffer",
							ArrayBuffer,
							[decoded.byteLength],
						);
						new Uint8Array(buffer).set(new Uint8Array(decoded));
						value = buffer;
					}
					break;
				}
				case "date":
					value = this.create("Date", Date, [node.time]);
					break;
				case "regexp": {
					const expression = this.create<RegExp>("RegExp", RegExp, [
						node.source,
						node.flags,
					]);
					expression.lastIndex = node.lastIndex;
					value = expression;
					break;
				}
				case "recipe":
					value = resolveRecipe(node.name);
					this.registerRecipe(value, node.name);
					break;
				case "module":
					value = resolveModule(node);
					this.registerModule(
						value,
						node.specifier,
						node.imported,
						node.attributes,
					);
					break;
				case "view":
					viewIds.push(id);
					continue;
				case "checkpoint":
					value = undefined;
					break;
			}
			objects.set(id, value);
			if (
				(typeof value === "object" && value !== null) ||
				typeof value === "function"
			)
				this.identities.set(value, id);
		}
		const read = (value: PortableValue): unknown => {
			if (value !== null && typeof value === "object") {
				if (!objects.has(value.ref))
					throw new Error(`Missing portable object ${value.ref}`);
				return objects.get(value.ref);
			}
			return value;
		};
		for (let i = 0; i < viewIds.length; i++) {
			const id = viewIds[i]!;
			const node = state.nodes[id]!;
			if (node.kind !== "view") continue;
			const buffer = read(node.buffer);
			if (!types.isArrayBuffer(buffer))
				throw new Error("Invalid typed-array buffer");
			if (node.constructor === "Buffer") {
				const object = Buffer.from(buffer, node.byteOffset, node.length);
				objects.set(id, object);
				this.identities.set(object, id);
				if (node.buffer !== null && typeof node.buffer === "object")
					this.bufferIdentities.set(object, node.buffer.ref);
				continue;
			}
			const Constructor = DECODE_VIEW_CONSTRUCTORS[node.constructor];
			if (!Constructor)
				throw new Error(`Unsupported typed array ${node.constructor}`);
			const object = this.create<ArrayBufferView>(
				node.constructor,
				Constructor,
				[buffer, node.byteOffset, node.length],
			);
			objects.set(id, object);
			this.identities.set(object, id);
		}
		const pending = (value: PortableValue): boolean =>
			value !== null &&
			typeof value === "object" &&
			state.nodes[value.ref]?.kind === "checkpoint";
		const fill = (restored = false): void => {
			for (const id in state.nodes) {
				if (!Object.hasOwn(state.nodes, id)) continue;
				const node = state.nodes[id]!;
				if (restored) {
					let hasPending = false;
					if (
						node.kind === "object" ||
						node.kind === "array" ||
						node.kind === "recipe"
					) {
						if (node.kind === "array" && node.elements) {
							for (let i = 0; i < node.elements.length; i++) {
								if (pending(node.elements[i])) {
									hasPending = true;
									break;
								}
							}
						}
						if (!hasPending) {
							for (const key in node.properties) {
								if (
									Object.hasOwn(node.properties, key) &&
									pending(node.properties[key])
								) {
									hasPending = true;
									break;
								}
							}
						}
					} else if (node.kind === "map") {
						hasPending = node.entries.some(
							([key, value]) => pending(key) || pending(value),
						);
					} else if (node.kind === "set") {
						hasPending = node.entries.some(pending);
					}
					if (!hasPending) continue;
				}
				const object = objects.get(id);
				if (node.kind === "array") {
					if (!Array.isArray(object))
						throw new Error("Invalid portable object");
					if (node.elements) {
						for (let i = 0; i < node.elements.length; i++)
							object[i] = read(node.elements[i]);
					}
					for (const key in node.properties) {
						if (!Object.hasOwn(node.properties, key)) continue;
						const decoded = read(node.properties[key]);
						if (key === "__proto__") {
							Object.defineProperty(object, key, {
								value: decoded,
								writable: true,
								enumerable: true,
								configurable: true,
							});
						} else {
							(object as unknown as Record<string, unknown>)[key] = decoded;
						}
					}
				} else if (node.kind === "object" || node.kind === "recipe") {
					if (
						(typeof object !== "object" || object === null) &&
						typeof object !== "function"
					)
						throw new Error("Invalid portable object");
					const target = object as Record<string, unknown>;
					for (const key in node.properties) {
						if (!Object.hasOwn(node.properties, key)) continue;
						const decoded = read(node.properties[key]);
						if (key === "__proto__") {
							Object.defineProperty(target, key, {
								value: decoded,
								writable: true,
								enumerable: true,
								configurable: true,
							});
						} else {
							target[key] = decoded;
						}
					}
				} else if (node.kind === "map" && types.isMap(object)) {
					object.clear();
					for (let i = 0; i < node.entries.length; i++) {
						const entry = node.entries[i]!;
						object.set(read(entry[0]), read(entry[1]));
					}
				} else if (node.kind === "set" && types.isSet(object)) {
					object.clear();
					for (let i = 0; i < node.entries.length; i++)
						object.add(read(node.entries[i]));
				}
			}
		};
		fill();
		const values: Record<string, unknown> = {};
		for (const name in state.roots) {
			if (Object.hasOwn(state.roots, name))
				values[name] = read(state.roots[name]);
		}
		return {
			values,
			restoreCheckpoints: async (resolve) => {
				let anyCheckpoint = false;
				for (const id in state.nodes) {
					if (!Object.hasOwn(state.nodes, id)) continue;
					const node = state.nodes[id]!;
					if (node.kind !== "checkpoint") continue;
					anyCheckpoint = true;
					const restore = resolve(node.restore);
					if (typeof restore !== "function")
						throw new Error(`TS restore helper ${node.restore} is unavailable`);
					let value: unknown;
					try {
						value = await restore(read(node.data));
					} catch (cause) {
						throw new CheckpointRestoreError(
							`TS restore ${node.restore} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
							ownersOfNode(state, id),
						);
					}
					if (
						(typeof value !== "object" || value === null) &&
						typeof value !== "function"
					)
						throw new CheckpointRestoreError(
							`TS restore ${node.restore} must return an object or function`,
							ownersOfNode(state, id),
						);
					objects.set(id, value);
					this.identities.set(value, id);
				}
				if (!anyCheckpoint) return;
				fill(true);
				for (const name in state.roots) {
					if (Object.hasOwn(state.roots, name))
						values[name] = read(state.roots[name]);
				}
			},
		};
	}
}

function findSkippedNodeDependency(
	root: PortableValue,
	nodes: Record<string, PortableNode>,
	skipped: ReadonlyMap<string, string>,
): string | undefined {
	if (root === null || typeof root !== "object") return undefined;
	const seen = new Set<string>();
	const stack: PortableValue[] = [root];
	while (stack.length > 0) {
		const value = stack.pop();
		if (value === null || typeof value !== "object") continue;
		if (seen.has(value.ref)) continue;
		seen.add(value.ref);
		const node = nodes[value.ref];
		if (!node) continue;
		if (node.kind === "recipe" && skipped.has(node.name)) {
			return `requires live-only recipe ${node.name}`;
		}
		if (
			node.kind === "checkpoint" &&
			(skipped.has(node.snapshot) || skipped.has(node.restore))
		) {
			return "requires live-only checkpoint helper";
		}
		if (
			node.kind === "object" ||
			node.kind === "array" ||
			node.kind === "recipe"
		) {
			if (node.kind === "array" && node.elements) {
				for (let i = 0; i < node.elements.length; i++) {
					const item = node.elements[i];
					if (item !== null && typeof item === "object") stack.push(item);
				}
			}
			for (const key in node.properties) {
				if (!Object.hasOwn(node.properties, key)) continue;
				const item = node.properties[key];
				if (item !== null && typeof item === "object") stack.push(item);
			}
		} else if (node.kind === "map") {
			for (let i = 0; i < node.entries.length; i++) {
				const entry = node.entries[i]!;
				if (entry[0] !== null && typeof entry[0] === "object")
					stack.push(entry[0]);
				if (entry[1] !== null && typeof entry[1] === "object")
					stack.push(entry[1]);
			}
		} else if (node.kind === "set") {
			for (let i = 0; i < node.entries.length; i++) {
				const item = node.entries[i];
				if (item !== null && typeof item === "object") stack.push(item);
			}
		} else if (node.kind === "view") {
			if (node.buffer !== null && typeof node.buffer === "object")
				stack.push(node.buffer);
		} else if (node.kind === "checkpoint") {
			if (node.data !== null && typeof node.data === "object")
				stack.push(node.data);
		}
	}
	return undefined;
}

export function bindingDependencies(binding: BindingRecipe): string[] {
	return [
		...(binding.references ?? []),
		...(binding.checkpoint
			? [binding.checkpoint.snapshot, binding.checkpoint.restore]
			: []),
	];
}

function descriptors(value: object): Map<PropertyKey, PropertyDescriptor> {
	return new Map(
		Reflect.ownKeys(value).map((key) => [
			key,
			Object.getOwnPropertyDescriptor(value, key) ?? {},
		]),
	);
}
function sameDescriptors(
	value: object,
	expected: Map<PropertyKey, PropertyDescriptor>,
	allowAdditional = false,
): boolean {
	if (!allowAdditional && Reflect.ownKeys(value).length !== expected.size)
		return false;
	for (const [key, before] of expected) {
		const after = Object.getOwnPropertyDescriptor(value, key);
		if (
			!after ||
			before.value !== after.value ||
			before.get !== after.get ||
			before.set !== after.set ||
			before.writable !== after.writable ||
			before.enumerable !== after.enumerable ||
			before.configurable !== after.configurable
		)
			return false;
	}
	return true;
}
