import { randomUUID } from "node:crypto";
import type {
	BindingRecipe,
	PortableNode,
	PortableState,
	PortableValue,
} from "./portable-state.ts";

/** Profiles are loaded by value: their graph IDs must not alias an existing session graph. */
export function forkPortableState(original: PortableState): PortableState {
	const prefix = randomUUID();
	return remapPortableState(original, (index) => `${prefix}:${index}`);
}

function cloneBindingRecipe(binding: BindingRecipe): BindingRecipe {
	return {
		...binding,
		...(binding.references ? { references: [...binding.references] } : {}),
		...(binding.module
			? {
					module: {
						...binding.module,
						...(binding.module.attributes
							? { attributes: { ...binding.module.attributes } }
							: {}),
					},
				}
			: {}),
		...(binding.checkpoint ? { checkpoint: { ...binding.checkpoint } } : {}),
	};
}

export function clonePortableStateShallow(
	original: PortableState,
): PortableState {
	const bindings: Record<string, BindingRecipe> = {};
	for (const key in original.bindings) {
		if (Object.hasOwn(original.bindings, key))
			bindings[key] = cloneBindingRecipe(original.bindings[key]!);
	}
	return {
		version: 1,
		roots: { ...original.roots },
		nodes: { ...original.nodes },
		bindings,
		pins: [...original.pins],
		imports: [...original.imports],
	};
}

export function remapPortableState(
	original: PortableState,
	identity: (index: number) => string,
): PortableState {
	const ids = new Map<string, string>();
	let index = 0;
	for (const id in original.nodes) {
		if (Object.hasOwn(original.nodes, id)) ids.set(id, identity(index++));
	}
	const remap = (value: PortableValue): PortableValue =>
		value !== null && typeof value === "object"
			? { ref: ids.get(value.ref) ?? value.ref }
			: value;
	const remapRecord = (
		values: Record<string, PortableValue>,
	): Record<string, PortableValue> => {
		const out: Record<string, PortableValue> = {};
		for (const key in values) {
			if (!Object.hasOwn(values, key)) continue;
			const mapped = remap(values[key]);
			if (key === "__proto__") {
				Object.defineProperty(out, key, {
					value: mapped,
					enumerable: true,
					writable: true,
					configurable: true,
				});
			} else {
				out[key] = mapped;
			}
		}
		return out;
	};
	const nodes: Record<string, PortableNode> = {};
	for (const id in original.nodes) {
		if (!Object.hasOwn(original.nodes, id)) continue;
		const node = original.nodes[id]!;
		const mappedId = ids.get(id) ?? id;
		let cloned: PortableNode;
		switch (node.kind) {
			case "object":
				cloned = {
					kind: "object",
					nullPrototype: node.nullPrototype,
					properties: remapRecord(node.properties),
				};
				break;
			case "array":
				cloned = {
					kind: "array",
					length: node.length,
					properties: remapRecord(node.properties),
					...(node.elements ? { elements: node.elements.map(remap) } : {}),
				};
				break;
			case "recipe":
				cloned = {
					kind: "recipe",
					name: node.name,
					properties: remapRecord(node.properties),
				};
				break;
			case "map":
				cloned = {
					kind: "map",
					entries: node.entries.map(([key, value]) => [
						remap(key),
						remap(value),
					]),
				};
				break;
			case "set":
				cloned = {
					kind: "set",
					entries: node.entries.map(remap),
				};
				break;
			case "view":
				cloned = {
					kind: "view",
					constructor: node.constructor,
					buffer: remap(node.buffer),
					byteOffset: node.byteOffset,
					length: node.length,
				};
				break;
			case "checkpoint":
				cloned = {
					kind: "checkpoint",
					snapshot: node.snapshot,
					restore: node.restore,
					data: remap(node.data),
				};
				break;
			case "binary":
				cloned = {
					kind: "binary",
					bytes: node.bytes.slice(),
					...(node.raw ? { raw: true } : {}),
				};
				break;
			case "date":
				cloned = { kind: "date", time: node.time };
				break;
			case "regexp":
				cloned = {
					kind: "regexp",
					source: node.source,
					flags: node.flags,
					lastIndex: node.lastIndex,
				};
				break;
			case "module":
				cloned = {
					kind: "module",
					specifier: node.specifier,
					imported: node.imported,
					...(node.attributes ? { attributes: { ...node.attributes } } : {}),
				};
				break;
		}
		nodes[mappedId] = cloned;
	}
	const bindings: Record<string, BindingRecipe> = {};
	for (const key in original.bindings) {
		if (Object.hasOwn(original.bindings, key))
			bindings[key] = cloneBindingRecipe(original.bindings[key]!);
	}
	return {
		version: 1,
		roots: remapRecord(original.roots),
		nodes,
		bindings,
		pins: [...original.pins],
		imports: [...original.imports],
	};
}

/** Roots containing checkpoint identities must be initialised after reconstruction. */
export function checkpointRoots(state: PortableState): string[] {
	let hasAnyCheckpoint = false;
	for (const id in state.nodes) {
		if (
			Object.hasOwn(state.nodes, id) &&
			state.nodes[id]?.kind === "checkpoint"
		) {
			hasAnyCheckpoint = true;
			break;
		}
	}
	if (!hasAnyCheckpoint) return [];
	const memo = new Map<string, boolean>();
	const contains = (value: PortableValue, visiting: Set<string>): boolean => {
		if (value === null || typeof value !== "object") return false;
		const ref = value.ref;
		const cached = memo.get(ref);
		if (cached !== undefined) return cached;
		if (visiting.has(ref)) return false;
		const node = state.nodes[ref];
		if (!node) return false;
		if (node.kind === "checkpoint") {
			memo.set(ref, true);
			return true;
		}
		visiting.add(ref);
		let found = false;
		if (
			node.kind === "object" ||
			node.kind === "array" ||
			node.kind === "recipe"
		) {
			if (node.kind === "array" && node.elements) {
				for (let i = 0; i < node.elements.length; i++) {
					if (contains(node.elements[i], visiting)) {
						found = true;
						break;
					}
				}
			}
			if (!found) {
				for (const key in node.properties) {
					if (
						Object.hasOwn(node.properties, key) &&
						contains(node.properties[key], visiting)
					) {
						found = true;
						break;
					}
				}
			}
		} else if (node.kind === "map") {
			for (let i = 0; i < node.entries.length; i++) {
				const entry = node.entries[i]!;
				if (contains(entry[0], visiting) || contains(entry[1], visiting)) {
					found = true;
					break;
				}
			}
		} else if (node.kind === "set") {
			for (let i = 0; i < node.entries.length; i++) {
				if (contains(node.entries[i], visiting)) {
					found = true;
					break;
				}
			}
		} else if (node.kind === "view") {
			found = contains(node.buffer, visiting);
		}
		visiting.delete(ref);
		// Only cache definitive results when not inside an unresolved cycle
		if (found || visiting.size === 0) memo.set(ref, found);
		return found;
	};
	const result: string[] = [];
	for (const name in state.roots) {
		if (
			Object.hasOwn(state.roots, name) &&
			contains(state.roots[name], new Set())
		)
			result.push(name);
	}
	return result;
}

export function samePortableValue(left: unknown, right: unknown): boolean {
	if (Object.is(left, right)) return true;
	if (
		typeof left !== "object" ||
		left === null ||
		typeof right !== "object" ||
		right === null
	)
		return false;
	if (left instanceof Uint8Array || right instanceof Uint8Array) {
		if (!(left instanceof Uint8Array && right instanceof Uint8Array))
			return false;
		if (left.byteLength !== right.byteLength) return false;
		return Buffer.compare(left, right) === 0;
	}
	if (Array.isArray(left) || Array.isArray(right)) {
		if (!Array.isArray(left) || !Array.isArray(right)) return false;
		if (left.length !== right.length) return false;
		for (let i = 0; i < left.length; i++) {
			if (!samePortableValue(left[i], right[i])) return false;
		}
		return true;
	}
	const leftObj = left as Record<string, unknown>;
	const rightObj = right as Record<string, unknown>;
	let leftCount = 0;
	for (const key in leftObj) {
		if (!Object.hasOwn(leftObj, key)) continue;
		leftCount++;
		if (
			!Object.hasOwn(rightObj, key) ||
			!samePortableValue(leftObj[key], rightObj[key])
		)
			return false;
	}
	let rightCount = 0;
	for (const key in rightObj) {
		if (Object.hasOwn(rightObj, key)) rightCount++;
	}
	return leftCount === rightCount;
}

export function samePortableState(
	left: PortableState,
	right: PortableState,
): boolean {
	if (left === right) return true;
	return (
		samePortableValue(left.pins, right.pins) &&
		samePortableValue(left.imports, right.imports) &&
		samePortableValue(left.roots, right.roots) &&
		samePortableValue(left.bindings, right.bindings) &&
		samePortableValue(left.nodes, right.nodes)
	);
}

/** Three-way merge is synchronous; the client persists before publishing this candidate. */
export function mergeState(
	start: PortableState,
	current: PortableState,
	candidate: PortableState,
): { state: PortableState; conflicts: string[]; changed: boolean } {
	if (samePortableState(start, candidate)) {
		return { state: current, conflicts: [], changed: false };
	}
	const state = clonePortableStateShallow(current);
	const conflicts: string[] = [];
	let changed = false;
	for (const field of ["roots", "nodes", "bindings"] as const) {
		const before: Record<string, unknown> = start[field];
		const latest: Record<string, unknown> = current[field];
		const proposed: Record<string, unknown> = candidate[field];
		const merged: Record<string, unknown> = state[field];
		const keys = new Set<string>();
		for (const key in before) if (Object.hasOwn(before, key)) keys.add(key);
		for (const key in proposed) if (Object.hasOwn(proposed, key)) keys.add(key);
		for (const key of keys) {
			// A worker's unreachable node may still be retained by another cell's new alias.
			// Only compact the complete merged graph, never delete nodes from a partial snapshot.
			if (field === "nodes" && !Object.hasOwn(proposed, key)) continue;
			if (field === "nodes" && !Object.hasOwn(latest, key)) {
				setRecordValue(merged, key, proposed[key]);
				changed = true;
				continue;
			}
			const inBefore = Object.hasOwn(before, key);
			const inProposed = Object.hasOwn(proposed, key);
			if (
				inBefore === inProposed &&
				samePortableValue(before[key], proposed[key])
			)
				continue;
			const inLatest = Object.hasOwn(latest, key);
			if (
				inBefore !== inLatest ||
				!samePortableValue(before[key], latest[key])
			) {
				if (
					inLatest === inProposed &&
					samePortableValue(latest[key], proposed[key])
				)
					continue;
				conflicts.push(
					field === "nodes"
						? `shared data (${ownersOfNode(current, key).join(", ") || "retained value"})`
						: `binding ${key}`,
				);
				continue;
			}
			changed = true;
			if (inProposed) setRecordValue(merged, key, proposed[key]);
			else delete merged[key];
		}
	}
	const startPins = new Set(start.pins);
	const candidatePins = new Set(candidate.pins);
	const nextPins = [
		...new Set([
			...current.pins.filter(
				(name) => !startPins.has(name) || candidatePins.has(name),
			),
			...candidate.pins.filter((name) => !startPins.has(name)),
		]),
	];
	if (!samePortableValue(state.pins, nextPins)) {
		state.pins = nextPins;
		changed = true;
	}
	const nextImports = [...new Set([...current.imports, ...candidate.imports])];
	if (!samePortableValue(state.imports, nextImports)) {
		state.imports = nextImports;
		changed = true;
	}
	return { state, conflicts, changed };
}

function setRecordValue(
	target: Record<string, unknown>,
	key: string,
	value: unknown,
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

export function ownersOfNode(state: PortableState, target: string): string[] {
	const owners: string[] = [];
	for (const name in state.roots) {
		if (!Object.hasOwn(state.roots, name)) continue;
		const seen = new Set<string>();
		const stack: PortableValue[] = [state.roots[name]];
		let found = false;
		while (stack.length > 0) {
			const value = stack.pop();
			if (value === null || typeof value !== "object") continue;
			if (value.ref === target) {
				found = true;
				break;
			}
			if (seen.has(value.ref)) continue;
			seen.add(value.ref);
			const node = state.nodes[value.ref];
			if (!node) continue;
			if (
				node.kind === "object" ||
				node.kind === "array" ||
				node.kind === "recipe"
			) {
				if (node.kind === "array" && node.elements) {
					for (let i = 0; i < node.elements.length; i++)
						stack.push(node.elements[i]);
				}
				for (const key in node.properties) {
					if (Object.hasOwn(node.properties, key))
						stack.push(node.properties[key]);
				}
			} else if (node.kind === "map") {
				for (let i = 0; i < node.entries.length; i++) {
					const entry = node.entries[i]!;
					stack.push(entry[0], entry[1]);
				}
			} else if (node.kind === "set") {
				for (let i = 0; i < node.entries.length; i++)
					stack.push(node.entries[i]);
			} else if (node.kind === "view") {
				stack.push(node.buffer);
			} else if (node.kind === "checkpoint") {
				stack.push(node.data);
			}
		}
		if (found) owners.push(name);
	}
	return owners;
}

export function compactState(state: PortableState): PortableState {
	const reachable = new Set<string>();
	const stack: PortableValue[] = [];
	for (const key in state.roots) {
		if (Object.hasOwn(state.roots, key)) stack.push(state.roots[key]);
	}
	while (stack.length > 0) {
		const value = stack.pop();
		if (value === null || typeof value !== "object") continue;
		if (reachable.has(value.ref)) continue;
		reachable.add(value.ref);
		const node = state.nodes[value.ref];
		if (!node) throw new Error(`Missing portable object ${value.ref}`);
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
	let totalNodes = 0;
	for (const id in state.nodes) {
		if (Object.hasOwn(state.nodes, id)) totalNodes++;
	}
	if (reachable.size === totalNodes) return state;
	const compacted: Record<string, PortableNode> = {};
	for (const id of reachable) {
		compacted[id] = state.nodes[id]!;
	}
	state.nodes = compacted;
	return state;
}
