import { types } from "node:util";

const ERROR_NAMES = new Set([
	"Error",
	"EvalError",
	"RangeError",
	"ReferenceError",
	"SyntaxError",
	"TypeError",
	"URIError",
	"AggregateError",
]);

/** IPC and hook events are data, not durable recipes; clone them into the cell's realm. */
export class RealmValues {
	private readonly constructors: Readonly<Record<string, Function>>;
	constructor(constructors: Readonly<Record<string, Function>>) {
		this.constructors = constructors;
	}

	error(value: unknown): unknown {
		return this.clone(
			types.isNativeError(value) ? value : new Error(String(value)),
		);
	}

	clone(value: unknown): unknown {
		const seen = new Map<object, unknown>();
		const create = (name: string, args: unknown[]): object => {
			const constructor = this.constructors[name];
			if (!constructor)
				throw new Error(
					`This TS value cannot be copied (${name}); use plain data instead`,
				);
			return Reflect.construct(constructor, args);
		};
		const copy = (value: unknown): unknown => {
			if (value === null || value === undefined) return value;
			const kind = typeof value;
			if (
				kind === "string" ||
				kind === "number" ||
				kind === "boolean" ||
				kind === "bigint"
			)
				return value;
			if (kind === "symbol")
				throw new Error(
					"Symbols cannot be copied into a TS cell; use plain data instead",
				);
			if (kind === "function")
				throw new Error(
					"Functions cannot be copied into a TS cell; use plain data instead",
				);
			const obj = value as object;
			if (seen.has(obj)) return seen.get(obj);
			if (Array.isArray(obj)) {
				const len = obj.length;
				const arr = create("Array", [len]) as unknown[];
				seen.set(obj, arr);
				let ownIndexCount = 0;
				for (let i = 0; i < len; i++) {
					if (Object.hasOwn(obj, i)) {
						ownIndexCount++;
						arr[i] = copy(obj[i]);
					}
				}
				const keys = Object.keys(obj);
				if (keys.length !== ownIndexCount) {
					const target = arr as unknown as Record<string, unknown>;
					for (let i = 0; i < keys.length; i++) {
						const key = keys[i]!;
						const idx = Number(key);
						if (
							Number.isInteger(idx) &&
							idx >= 0 &&
							idx < len &&
							String(idx) === key
						)
							continue;
						const copied = copy(Reflect.get(obj, key));
						if (key === "__proto__") {
							Object.defineProperty(target, key, {
								value: copied,
								enumerable: true,
								writable: true,
								configurable: true,
							});
						} else {
							target[key] = copied;
						}
					}
				}
				return arr;
			}
			const proto: unknown = Object.getPrototypeOf(obj);
			if (
				types.isSharedArrayBuffer(obj) ||
				types.isWeakMap(obj) ||
				types.isWeakSet(obj) ||
				types.isPromise(obj)
			)
				throw new Error(
					"This value cannot be copied into a TS cell; use settled plain data or ordinary containers instead",
				);
			let result: object;
			if (proto === Object.prototype || proto === null) {
				result = proto === null ? Object.create(null) : create("Object", []);
				seen.set(obj, result);
				const target = result as Record<string, unknown>;
				const source = obj as Record<string, unknown>;
				for (const key in source) {
					if (!Object.hasOwn(source, key)) continue;
					const copied = copy(source[key]);
					if (key === "__proto__") {
						Object.defineProperty(target, key, {
							value: copied,
							enumerable: true,
							writable: true,
							configurable: true,
						});
					} else {
						target[key] = copied;
					}
				}
				return result;
			}
			if (types.isMap(obj)) {
				result = create("Map", []);
				seen.set(obj, result);
				for (const [key, item] of obj)
					Map.prototype.set.call(result, copy(key), copy(item));
				return result;
			}
			if (types.isSet(obj)) {
				result = create("Set", []);
				seen.set(obj, result);
				for (const item of obj) Set.prototype.add.call(result, copy(item));
				return result;
			}
			if (types.isArrayBuffer(obj)) {
				result = create("ArrayBuffer", [obj.byteLength]);
				seen.set(obj, result);
				if (!types.isArrayBuffer(result))
					throw new Error("TS could not receive binary data");
				new Uint8Array(result).set(new Uint8Array(obj));
				return result;
			}
			if (ArrayBuffer.isView(obj)) {
				if (Buffer.isBuffer(obj)) {
					if (!types.isArrayBuffer(obj.buffer))
						throw new Error(
							"Shared buffers cannot be copied into a TS cell; use a fixed ArrayBuffer instead",
						);
					// Isolate Node's pooled 8 KiB Buffer slab: copy only the Buffer's slice.
					const sliceBuffer = create("ArrayBuffer", [obj.byteLength]);
					if (!types.isArrayBuffer(sliceBuffer))
						throw new Error("TS could not receive binary data");
					new Uint8Array(sliceBuffer).set(
						new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength),
					);
					result = Buffer.from(sliceBuffer, 0, obj.byteLength);
					seen.set(obj, result);
					return result;
				}
				const buffer = copy(obj.buffer);
				if (!types.isArrayBuffer(buffer))
					throw new Error(
						"Shared buffers cannot be copied into a TS cell; use a fixed ArrayBuffer instead",
					);
				if (types.isDataView(obj))
					result = create("DataView", [buffer, obj.byteOffset, obj.byteLength]);
				else {
					const name = Object.prototype.toString.call(obj).slice(8, -1);
					result = create(name, [
						buffer,
						obj.byteOffset,
						Reflect.get(obj, "length"),
					]);
				}
				seen.set(obj, result);
				return result;
			}
			if (types.isDate(obj)) result = create("Date", [obj.getTime()]);
			else if (types.isRegExp(obj)) {
				result = create("RegExp", [obj.source, obj.flags]);
				Reflect.set(result, "lastIndex", obj.lastIndex);
			} else if (types.isNativeError(obj)) {
				const name = ERROR_NAMES.has(obj.name) ? obj.name : "Error";
				result = create(
					name,
					name === "AggregateError" ? [[], obj.message] : [obj.message],
				);
				seen.set(obj, result);
				for (const key of ["name", "message", "stack", "cause", "errors"])
					if (Object.hasOwn(obj, key))
						Object.defineProperty(result, key, {
							value: copy(Reflect.get(obj, key)),
							writable: true,
							configurable: true,
						});
			} else {
				result = create("Object", []);
			}
			seen.set(obj, result);
			const target = result as Record<string, unknown>;
			for (const key of Object.keys(obj)) {
				const copied = copy(Reflect.get(obj, key));
				if (key === "__proto__") {
					Object.defineProperty(target, key, {
						value: copied,
						enumerable: true,
						writable: true,
						configurable: true,
					});
				} else {
					target[key] = copied;
				}
			}
			return result;
		};
		return copy(value);
	}
}
