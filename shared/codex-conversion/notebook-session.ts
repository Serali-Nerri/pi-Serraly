import type { Runtime } from "psychoscript";
import { formatCellDiagnostic } from "./cell-diagnostic.ts";
import {
	MAX_NOTEBOOK_BYTES,
	NOTEBOOK_DATA_FILE,
	NOTEBOOK_FILE,
	notebookItems,
	notebookProgram,
} from "./notebook-file.ts";

/** The notebook's two files, wherever the project lives. Paths are relative to it. */
export interface NotebookFiles {
	/** Undefined when the file doesn't exist. */
	read(file: string): Promise<string | undefined>;
	write(file: string, text: string): Promise<void>;
}

/** Each stored value as JSON text, the way the cell store keeps it. */
type NotebookData = Readonly<Record<string, string>>;

export interface NotebookStore {
	readonly dirty: boolean;
	snapshot(): Record<string, string>;
	hydrate(entries: NotebookData): void;
}

/** Run id of the notebook's own evaluation. Hosts refuse tool calls under it. */
export const NOTEBOOK_RUN = "notebook";

export async function readNotebook(files: NotebookFiles): Promise<string> {
	const text = (await files.read(NOTEBOOK_FILE)) ?? "";
	if (text.length > MAX_NOTEBOOK_BYTES)
		throw new Error(NOTEBOOK_FILE + " is too large. Keep it under 512 KB.");
	return text;
}

async function readNotebookData(files: NotebookFiles): Promise<NotebookData> {
	const text = await files.read(NOTEBOOK_DATA_FILE);
	if (!text?.trim()) return {};
	const saved: unknown = JSON.parse(text);
	if (!saved || typeof saved !== "object" || Array.isArray(saved))
		throw new Error(NOTEBOOK_DATA_FILE + " must hold a JSON object");
	return Object.fromEntries(
		Object.entries(saved).map(([key, value]) => [key, JSON.stringify(value)]),
	);
}

function withLocalChanges(
	project: NotebookData,
	before: NotebookData,
	after: NotebookData,
) {
	const known = [...new Set([...Object.keys(before), ...Object.keys(after)])];
	const keys = known.filter((key) => before[key] !== after[key]);
	if (!keys.length) return project;
	const merged = new Map(Object.entries(project));
	for (const key of keys) {
		if (Object.hasOwn(after, key)) merged.set(key, after[key]!);
		else merged.delete(key);
	}
	return Object.fromEntries(merged);
}

async function saveNotebookData(
	files: NotebookFiles,
	before: NotebookData,
	after: NotebookData,
) {
	const project = await readNotebookData(files);
	const merged = withLocalChanges(project, before, after);
	if (merged === project) return;
	const values = Object.fromEntries(
		Object.entries(merged)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, value]) => [key, JSON.parse(value) as unknown]),
	);
	await files.write(NOTEBOOK_DATA_FILE, JSON.stringify(values, null, 2) + "\n");
}

/** The project notebook as one chat's session has it. */
export class LoadedNotebook {
	#text: string | undefined;
	#problem: string | undefined;
	#hasLoadedScript = false;
	#baseline: NotebookData = {};

	/** What the file declares, so a list of bindings can leave it out. */
	get names(): ReadonlySet<string> {
		return new Set(notebookItems(this.#text ?? "").map(({ name }) => name));
	}

	/**
	 * Declares what changed since the last cell. A broken file keeps the last
	 * working declarations. Answers what the agent should know about it. Ask again
	 * after the cell, which may have fixed it.
	 */
	async refresh(
		session: Runtime.Session,
		store: NotebookStore,
		files: NotebookFiles,
		signal?: AbortSignal,
	): Promise<string | undefined> {
		let text: string;
		try {
			text = await readNotebook(files);
			const project = await readNotebookData(files);
			store.hydrate(
				store.dirty
					? withLocalChanges(project, this.#baseline, store.snapshot())
					: project,
			);
			this.#baseline = project;
		} catch (error) {
			signal?.throwIfAborted();
			return error instanceof Error ? error.message : String(error);
		}
		if (text === this.#text) return this.#problem;
		this.#text = text;
		this.#problem = undefined;
		if (!text.trim()) return;
		const loaded = await session.eval(notebookProgram(text), {
			runId: NOTEBOOK_RUN,
			typescript: true,
			...(signal && { signal }),
		});
		if (loaded.ok) this.#hasLoadedScript = true;
		else
			this.#problem =
				NOTEBOOK_FILE +
				(this.#hasLoadedScript
					? " does not load. Its last working version stays in use. Fix it: "
					: " does not load, so nothing in it is available. Fix it: ") +
				formatCellDiagnostic(loaded.error);
		return this.#problem;
	}

	async save(store: NotebookStore, files: NotebookFiles) {
		const after = store.snapshot();
		await saveNotebookData(files, this.#baseline, after);
		this.#baseline = after;
	}
}

/** Declares the notebook in a session with nothing else in it. */
export async function notebookProblem(
	engine: typeof Runtime,
	text: string,
	signal?: AbortSignal,
): Promise<string | null> {
	if (!text.trim()) return null;
	await engine.warmup();
	const session = engine
		.make({ typescript: true, globals: () => ({}) })
		.experimental.session({ typescript: true });
	const loaded = await session.eval(notebookProgram(text), {
		typescript: true,
		...(signal && { signal }),
	});
	return loaded.ok ? null : formatCellDiagnostic(loaded.error);
}
