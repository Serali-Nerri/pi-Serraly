/**
 * The PCC Notebook: a project's ready-made scripts and values in one plain file.
 * People and agents edit it. Cells use what it declares by name.
 */
export const NOTEBOOK_FILE = ".pi/notebook.ts";
/** What `store()` keeps for the project, beside the scripts. */
export const NOTEBOOK_DATA_FILE = ".pi/notebook.json";
export const MAX_NOTEBOOK_BYTES = 512 * 1024;

export type NotebookItem = {
	name: string;
	kind: "script" | "value";
	/** How a cell uses it: `findPins(limit = 10)` or `STAGING_URL`. */
	usage: string;
	/** The comment above it. */
	description: string;
	source: string;
	start: number;
	end: number;
};

// Declarations start in the first column. That is also how formatters print them.
const DECLARATION =
	/^(?:export\s+)?(?:(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)|(const|let|var|class)\s+([A-Za-z_$][\w$]*))/;
const FUNCTION_VALUE =
	/^(?:export\s+)?(?:const|let|var)\s+[\w$]+[^=]*=\s*(?:async\s*)?(?:function\b|\(|[\w$]+\s*=>)/;

/** The text of the first balanced (…) in a declaration, comments and types included. */
function parameters(source: string): string {
	const open = source.indexOf("(");
	if (open < 0) return "()";
	let depth = 0;
	for (let i = open; i < source.length; i++) {
		if (source[i] === "(") depth++;
		else if (source[i] === ")" && --depth === 0)
			return source
				.slice(open, i + 1)
				.replace(/\s+/g, " ")
				.slice(0, 160);
	}
	return "()";
}

function comment(lines: readonly string[]): string {
	return lines
		.map((line) =>
			line
				.trim()
				.replace(/^\/\*\*?|\*\/$/g, "")
				.replace(/^(?:\/\/|\*)/, "")
				.trim(),
		)
		.filter(Boolean)
		.join(" ")
		.slice(0, 240);
}

/** The first line of the comment directly above `line`, or `line` itself. */
function commentStart(lines: readonly string[], line: number): number {
	let at = line;
	if (lines[at - 1]?.trimEnd().endsWith("*/")) {
		while (at > 0 && !lines[at - 1]!.trimStart().startsWith("/*")) at--;
		return Math.max(0, at - 1);
	}
	while (at > 0 && lines[at - 1]!.startsWith("//")) at--;
	return at;
}

export function notebookItems(text: string): NotebookItem[] {
	const lines = text.split("\n");
	const offsets = [0];
	for (const line of lines) offsets.push(offsets.at(-1)! + line.length + 1);
	const found = lines.flatMap((line, at) => {
		const match = DECLARATION.exec(line);
		if (!match) return [];
		return [
			{ at, from: commentStart(lines, at), name: (match[1] ?? match[3])! },
		];
	});
	return found.map(({ at, from, name }, i) => {
		const start = offsets[from]!;
		const next = found[i + 1];
		const end = Math.min(next ? offsets[next.from]! : text.length, text.length);
		const source = text.slice(start, end).trimEnd();
		const declaration = text.slice(offsets[at], end);
		const script =
			/^(?:export\s+)?(?:async\s+)?function\b/.test(declaration) ||
			FUNCTION_VALUE.test(declaration);
		return {
			name,
			kind: script ? ("script" as const) : ("value" as const),
			usage: script ? name + parameters(declaration) : name,
			description: comment(lines.slice(from, at)),
			source,
			start,
			end,
		};
	});
}

/** Replaces item `name`, or adds `source` at the end when `name` is null. */
export function writeNotebookItem(
	text: string,
	name: string | null,
	source: string,
): string {
	const body = source.trim();
	if (!body) throw new Error("Write a function, const, let or class.");
	if (!notebookItems(body).length)
		throw new Error("Start with a function, const, let or class.");
	const item = name === null ? undefined : itemNamed(text, name);
	const head = item ? text.slice(0, item.start) : text;
	const rest = item ? text.slice(item.end) : "";
	const next =
		[head.trimEnd(), body, rest.trim()].filter(Boolean).join("\n\n") + "\n";
	const names = notebookItems(next).map((entry) => entry.name);
	const twice = names.find((entry, i) => names.indexOf(entry) !== i);
	if (twice) throw new Error(twice + " is already in the notebook.");
	return next;
}

export function removeNotebookItem(text: string, name: string): string {
	const item = itemNamed(text, name);
	const next = [
		text.slice(0, item.start).trimEnd(),
		text.slice(item.end).trim(),
	]
		.filter(Boolean)
		.join("\n\n");
	return next ? next + "\n" : "";
}

function itemNamed(text: string, name: string): NotebookItem {
	const item = notebookItems(text).find((entry) => entry.name === name);
	if (!item) throw new Error(name + " is no longer in the notebook.");
	return item;
}

/** A session declares globals. It has no modules to export from. */
export function notebookProgram(text: string): string {
	return text.replace(
		/^export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/gm,
		"",
	);
}

const RULES =
	".pi/notebook.ts=project scripts+values, by name in every cell; reuse, don’t rewrite; worth reusing→save there + 1-line comment above; broken→fix there; top-level function/const/let/class only, no imports; store()/load()→whole project; no secrets";

/** What the agent reads about the notebook with each prompt. */
export function notebookPrompt(text: string): string {
	const items = notebookItems(text);
	const listed = items
		.slice(0, 100)
		.map(
			({ usage, description }) =>
				"- " + usage + (description ? ": " + description : ""),
		);
	return [
		RULES,
		items.length ? "In it now:" : "It is empty.",
		...listed,
		items.length > listed.length
			? "- " + (items.length - listed.length) + " more in the file"
			: "",
	]
		.filter(Boolean)
		.join("\n");
}
