import { createHash, randomUUID } from "node:crypto";
import {
	mkdir,
	readFile,
	readdir,
	rename,
	stat,
	unlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { acquireDirectoryLock } from "./directory-lock.ts";
import {
	clonePortableStateShallow,
	compactState,
	emptyState,
	mergeState,
	samePortableState,
	type PortableState,
} from "./portable-state.ts";

const VALID_BINDING_KINDS = new Set([
	"let",
	"const",
	"function",
	"class",
	"enum",
	"namespace",
	"type",
	"import",
]);
const IDENTIFIER_RE = /^[$_\p{ID_Start}][$_\u200c\u200d\p{ID_Continue}]*$/u;
const SAVE_NAME_RE = /^[a-zA-Z0-9_-]{1,100}$/;
const SAVE_FILE_RE = /^[a-zA-Z0-9_-]{1,100}\.bin$/;

export class TsStateStorage {
	readonly directory: string;
	readonly projectDirectory: string;
	private readonly profilesDirectory: string;
	private readonly maxBytes: number;
	private readonly createdDirectories = new Set<string>();
	constructor(
		agentDir: string,
		cwd: string,
		sessionId: string,
		maxBytes: number,
	) {
		this.maxBytes = maxBytes;
		const projectKey = createHash("sha256").update(cwd).digest("hex");
		this.projectDirectory = join(agentDir, "ts-state", "projects", projectKey);
		this.directory = join(
			this.projectDirectory,
			"sessions",
			createHash("sha256").update(sessionId).digest("hex"),
		);
		this.profilesDirectory = join(agentDir, "ts-state", "profiles");
	}
	private async ensureDirectory(directory: string): Promise<void> {
		if (this.createdDirectories.has(directory)) return;
		await mkdir(directory, { recursive: true, mode: 0o700 });
		this.createdDirectories.add(directory);
	}
	async read(name = "committed"): Promise<PortableState> {
		const state = await this.readPath(this.path(this.directory, name));
		if (state) return state;
		if (name === "committed") return emptyState();
		throw new Error(
			`No TS snapshot ${name}; inspect saved candidates before loading`,
		);
	}
	async initial(): Promise<{
		state: PortableState;
		observedProject: PortableState;
	}> {
		const [sessionState, observedProject] = await Promise.all([
			this.readPath(this.path(this.directory, "committed")),
			this.readPath(this.path(this.directory, "observed-project")),
		]);
		if (sessionState && observedProject) {
			return { state: sessionState, observedProject };
		}
		const project =
			(await this.readPath(this.path(this.projectDirectory, "committed"))) ??
			emptyState();
		return {
			state: sessionState ?? project,
			observedProject:
				observedProject ??
				(sessionState ? project : clonePortableStateShallow(project)),
		};
	}
	async readProfile(name: string): Promise<PortableState> {
		const state = await this.readPath(this.path(this.profilesDirectory, name));
		if (!state)
			throw new Error(
				`No saved TS profile ${name}; save a profile first or use notebook list.`,
			);
		return state;
	}
	async readProject(): Promise<PortableState> {
		return (
			(await this.readPath(this.path(this.projectDirectory, "committed"))) ??
			emptyState()
		);
	}
	async writeProfile(name: string, state: PortableState): Promise<void> {
		if (name.startsWith("candidate-"))
			throw new Error(
				"TS profile names starting with candidate- are reserved for recovery snapshots; choose another name",
			);
		await this.writePath(this.profilesDirectory, name, state);
	}
	async list(): Promise<{ profiles: string[]; candidates: string[] }> {
		const names = async (directory: string): Promise<string[]> => {
			try {
				return (await readdir(directory, { withFileTypes: true }))
					.filter((entry) => entry.isFile() && SAVE_FILE_RE.test(entry.name))
					.map((entry) => entry.name.slice(0, -4))
					.sort();
			} catch (error) {
				if (
					error instanceof Error &&
					"code" in error &&
					error.code === "ENOENT"
				)
					return [];
				throw error;
			}
		};
		const [profiles, sessionFiles] = await Promise.all([
			names(this.profilesDirectory),
			names(this.directory),
		]);
		return {
			profiles,
			candidates: sessionFiles.filter((name) => name.startsWith("candidate-")),
		};
	}
	async mergeProject(
		observed: PortableState,
		candidate: PortableState,
	): Promise<{ state: PortableState; conflicts: string[] }> {
		if (samePortableState(observed, candidate)) {
			return { state: observed, conflicts: [] };
		}
		await this.ensureDirectory(this.projectDirectory);
		const lock = await acquireDirectoryLock(
			join(this.projectDirectory, ".write-lock"),
			{ waitMs: 5000, staleMs: 30000, pollMs: 25 },
		);
		try {
			const current =
				(await this.readPath(this.path(this.projectDirectory, "committed"))) ??
				emptyState();
			const result = mergeState(observed, current, candidate);
			if (!result.conflicts.length && result.changed)
				await this.atomicWrite(
					this.projectDirectory,
					"committed",
					compactState(result.state),
				);
			return result;
		} finally {
			await lock.release();
		}
	}
	private async readPath(path: string): Promise<PortableState | undefined> {
		try {
			const info = await stat(path);
			if (info.size > this.maxBytes)
				throw new Error(
					"Saved notebook state exceeds the storage limit; use notebook reset or ask the user to increase the memory limit",
				);
			const bytes = await readFile(path);
			if (bytes.length > this.maxBytes)
				throw new Error(
					"Saved notebook state exceeds the storage limit; use notebook reset or ask the user to increase the memory limit",
				);
			const value: unknown = deserialize(bytes);
			assertPortableState(value);
			return value;
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT")
				return undefined;
			throw error;
		}
	}
	async write(
		state: PortableState,
		name = "committed",
		serialized?: Uint8Array,
	): Promise<void> {
		await this.writePath(this.directory, name, state, serialized);
	}
	private async writePath(
		directory: string,
		name: string,
		state: PortableState,
		serialized?: Uint8Array,
	): Promise<void> {
		await this.ensureDirectory(directory);
		const lock = await acquireDirectoryLock(join(directory, ".write-lock"), {
			waitMs: 5000,
			staleMs: 30000,
			pollMs: 25,
		});
		try {
			await this.atomicWrite(directory, name, state, serialized);
		} finally {
			await lock.release();
		}
	}
	private async atomicWrite(
		directory: string,
		name: string,
		state: PortableState,
		serialized?: Uint8Array,
	): Promise<void> {
		const path = this.path(directory, name);
		const bytes = serialized ?? serialize(state);
		if (bytes.byteLength > this.maxBytes)
			throw new Error(
				"TS state exceeds the session storage budget; release large bindings before retrying",
			);
		const temporary = join(directory, `.pending-${randomUUID()}`);
		try {
			await writeFile(temporary, bytes, { mode: 0o600 });
			await rename(temporary, path);
		} catch (error) {
			await unlink(temporary).catch(() => {});
			throw error;
		}
	}
	private path(directory: string, name: string): string {
		if (!SAVE_NAME_RE.test(name))
			throw new Error(
				"TS save names must contain 1–100 letters, numbers, underscores or hyphens",
			);
		return join(directory, `${name}.bin`);
	}
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function assertPortableState(
	value: unknown,
): asserts value is PortableState {
	if (
		!record(value) ||
		value["version"] !== 1 ||
		!record(value["roots"]) ||
		!record(value["nodes"]) ||
		!record(value["bindings"]) ||
		!Array.isArray(value["pins"]) ||
		!Array.isArray(value["imports"])
	)
		throw new Error("Invalid TS state; use notebook reset to start clean");
	const pins = value["pins"] as unknown[];
	const pinSet = new Set<string>();
	for (let i = 0; i < pins.length; i++) {
		const item = pins[i];
		if (typeof item !== "string")
			throw new Error("Invalid TS state; use notebook reset to start clean");
		pinSet.add(item);
	}
	const imports = value["imports"] as unknown[];
	for (let i = 0; i < imports.length; i++) {
		if (typeof imports[i] !== "string")
			throw new Error("Invalid TS state; use notebook reset to start clean");
	}
	const roots = value["roots"];
	const nodes = value["nodes"];
	const bindings = value["bindings"];
	const isValue = (item: unknown): boolean => {
		if (item === null || item === undefined) return true;
		const kind = typeof item;
		if (
			kind === "string" ||
			kind === "number" ||
			kind === "boolean" ||
			kind === "bigint"
		)
			return true;
		if (kind !== "object" || Array.isArray(item)) return false;
		const ref = (item as Record<string, unknown>)["ref"];
		return typeof ref === "string" && Object.hasOwn(nodes, ref);
	};
	for (const name in bindings) {
		if (!Object.hasOwn(bindings, name)) continue;
		const binding = bindings[name];
		if (
			!IDENTIFIER_RE.test(name) ||
			!record(binding) ||
			binding["name"] !== name ||
			typeof binding["kind"] !== "string" ||
			!VALID_BINDING_KINDS.has(binding["kind"]) ||
			typeof binding["declaration"] !== "string" ||
			(binding["source"] !== undefined && typeof binding["source"] !== "string")
		)
			throw new Error(`Invalid TS binding ${name}`);
		if (
			binding["references"] !== undefined &&
			(!Array.isArray(binding["references"]) ||
				!binding["references"].every((item) => typeof item === "string"))
		)
			throw new Error(`Invalid TS references for ${name}`);
		if (binding["checkpoint"] !== undefined) {
			const cp = binding["checkpoint"];
			if (
				!record(cp) ||
				typeof cp["snapshot"] !== "string" ||
				!Object.hasOwn(bindings, cp["snapshot"]) ||
				typeof cp["restore"] !== "string" ||
				!Object.hasOwn(bindings, cp["restore"])
			)
				throw new Error(`Invalid TS checkpoint helpers for ${name}`);
		}
		if (binding["hook"] !== undefined) {
			if (
				(binding["hook"] !== "startup" && binding["hook"] !== "tool_result") ||
				binding["kind"] !== "function" ||
				!pinSet.has(name)
			)
				throw new Error(
					`Invalid TS hook ${name}; hooks require pinned functions`,
				);
		}
		if (
			binding["module"] !== undefined &&
			(!record(binding["module"]) ||
				typeof binding["module"]["specifier"] !== "string" ||
				typeof binding["module"]["imported"] !== "string")
		)
			throw new Error(`Invalid TS module recipe ${name}`);
	}
	for (const name in roots) {
		if (Object.hasOwn(roots, name) && !isValue(roots[name]))
			throw new Error("Invalid TS root reference");
	}
	for (const id in nodes) {
		if (!Object.hasOwn(nodes, id)) continue;
		const node = nodes[id];
		if (!record(node)) throw new Error("Invalid TS graph node");
		switch (node["kind"]) {
			case "checkpoint":
				if (
					typeof node["snapshot"] !== "string" ||
					!Object.hasOwn(bindings, node["snapshot"]) ||
					typeof node["restore"] !== "string" ||
					!Object.hasOwn(bindings, node["restore"]) ||
					!isValue(node["data"])
				)
					throw new Error("Invalid TS checkpoint node");
				break;
			case "recipe": {
				const props = node["properties"];
				if (
					typeof node["name"] !== "string" ||
					!Object.hasOwn(bindings, node["name"]) ||
					!record(props)
				)
					throw new Error("Invalid TS recipe");
				for (const key in props) {
					if (Object.hasOwn(props, key) && !isValue(props[key]))
						throw new Error("Invalid TS recipe");
				}
				break;
			}
			case "module":
				if (
					typeof node["specifier"] !== "string" ||
					typeof node["imported"] !== "string" ||
					(node["attributes"] !== undefined &&
						(!record(node["attributes"]) ||
							!Object.values(node["attributes"]).every(
								(item) => typeof item === "string",
							)))
				)
					throw new Error("Invalid TS module recipe");
				break;
			case "binary":
				if (
					!(node["bytes"] instanceof Uint8Array) ||
					(node["raw"] !== undefined && node["raw"] !== true)
				)
					throw new Error("Invalid TS binary value");
				break;
			case "date":
				if (typeof node["time"] !== "number")
					throw new Error("Invalid TS date");
				break;
			case "regexp":
				if (
					typeof node["source"] !== "string" ||
					typeof node["flags"] !== "string" ||
					typeof node["lastIndex"] !== "number"
				)
					throw new Error("Invalid TS regexp");
				break;
			case "view":
				if (
					typeof node["constructor"] !== "string" ||
					!isValue(node["buffer"]) ||
					!Number.isSafeInteger(node["byteOffset"]) ||
					!Number.isSafeInteger(node["length"])
				)
					throw new Error("Invalid TS typed array");
				break;
			case "object": {
				const props = node["properties"];
				if (!record(props) || typeof node["nullPrototype"] !== "boolean")
					throw new Error("Invalid TS object node");
				for (const key in props) {
					if (Object.hasOwn(props, key) && !isValue(props[key]))
						throw new Error("Invalid TS object node");
				}
				break;
			}
			case "array": {
				const props = node["properties"];
				if (
					!record(props) ||
					!Number.isSafeInteger(node["length"]) ||
					Number(node["length"]) < 0
				)
					throw new Error("Invalid TS object node");
				const elements = node["elements"];
				if (elements !== undefined) {
					if (!Array.isArray(elements))
						throw new Error("Invalid TS object node");
					for (let i = 0; i < elements.length; i++) {
						if (!isValue(elements[i]))
							throw new Error("Invalid TS object node");
					}
				}
				for (const key in props) {
					if (Object.hasOwn(props, key) && !isValue(props[key]))
						throw new Error("Invalid TS object node");
				}
				break;
			}
			case "map": {
				const entries = node["entries"];
				if (!Array.isArray(entries)) throw new Error("Invalid TS map");
				for (let i = 0; i < entries.length; i++) {
					const entry: unknown = entries[i];
					if (
						!Array.isArray(entry) ||
						entry.length !== 2 ||
						!isValue(entry[0]) ||
						!isValue(entry[1])
					)
						throw new Error("Invalid TS map");
				}
				break;
			}
			case "set": {
				const entries = node["entries"];
				if (!Array.isArray(entries)) throw new Error("Invalid TS set");
				for (let i = 0; i < entries.length; i++) {
					if (!isValue(entries[i])) throw new Error("Invalid TS set");
				}
				break;
			}
			default:
				throw new Error("Unknown TS graph node");
		}
	}
}
