import { readFileSync } from "node:fs";
import { openFileAtPath, resolvePatchPath } from "../../patch/paths.ts";
import type { ParsedPatchAction } from "../../patch/types.ts";

export interface PreviewLine {
	lineNumber: number;
	marker: " " | "+" | "-";
	text: string;
}

export interface FileSummary {
	verb: "Added" | "Deleted" | "Edited";
	path: string;
	movePath?: string | undefined;
	added: number;
	removed: number;
}

export interface FilePreview extends FileSummary {
	lines: PreviewLine[];
}

export function buildFileSummaries(
	actions: readonly ParsedPatchAction[],
	cwd: string,
): FileSummary[] {
	const files: FileSummary[] = [];
	for (let index = 0; index < actions.length; index += 1) {
		const action = actions[index]!;
		const next = actions[index + 1];
		if (
			action.type === "delete" &&
			next?.type === "add" &&
			action.path === next.path
		) {
			files.push({
				verb: "Edited",
				path: action.path,
				added: countTextLines(next.newFile ?? ""),
				removed: countFileLines(action.path, cwd),
			});
			index += 1;
			continue;
		}
		files.push(buildFileSummary(action, cwd));
	}
	return files;
}

function buildFileSummary(action: ParsedPatchAction, cwd: string): FileSummary {
	if (action.type === "add") {
		return {
			verb: "Added",
			path: action.path,
			added: countTextLines(action.newFile ?? ""),
			removed: 0,
		};
	}

	if (action.type === "delete") {
		return {
			verb: "Deleted",
			path: action.path,
			added: 0,
			removed: countFileLines(action.path, cwd),
		};
	}

	const { added, removed } = countUpdateActionLines(action.lines);
	return {
		verb: "Edited",
		path: action.path,
		movePath: action.movePath,
		added,
		removed,
	};
}

function countUpdateActionLines(lines: readonly string[] | undefined): {
	added: number;
	removed: number;
} {
	if (!lines) {
		return { added: 0, removed: 0 };
	}
	let added = 0;
	let removed = 0;
	let index = 0;
	while (index < lines.length) {
		const line = lines[index]!;
		if (line === "*** End of File") {
			break;
		}
		if (!line.startsWith("@@")) {
			index += 1;
			continue;
		}
		index += 1;
		while (
			index < lines.length &&
			!lines[index]!.startsWith("@@") &&
			lines[index] !== "*** End of File"
		) {
			const first = lines[index]!.charCodeAt(0);
			if (first === 43) added += 1;
			else if (first === 45) removed += 1;
			index += 1;
		}
	}
	return { added, removed };
}

export function buildFilePreviews(
	actions: readonly ParsedPatchAction[],
	cwd: string,
): FilePreview[] {
	const files: FilePreview[] = [];
	for (let index = 0; index < actions.length; index += 1) {
		const action = actions[index]!;
		const next = actions[index + 1];
		if (
			action.type === "delete" &&
			next?.type === "add" &&
			action.path === next.path
		) {
			const deleted = buildFilePreview(action, cwd);
			const added = buildFilePreview(next, cwd);
			files.push({
				verb: "Edited",
				path: action.path,
				added: added.added,
				removed: deleted.removed,
				lines: [...deleted.lines, ...added.lines],
			});
			index += 1;
			continue;
		}
		files.push(buildFilePreview(action, cwd));
	}
	return files;
}

function buildFilePreview(action: ParsedPatchAction, cwd: string): FilePreview {
	if (action.type === "add") {
		const lines = splitFileLines(action.newFile ?? "");
		return {
			verb: "Added",
			path: action.path,
			added: lines.length,
			removed: 0,
			lines: lines.map((text, index) => ({
				lineNumber: index + 1,
				marker: "+",
				text,
			})),
		};
	}

	if (action.type === "delete") {
		const deletedLines = readFileLines(action.path, cwd);
		return {
			verb: "Deleted",
			path: action.path,
			added: 0,
			removed: deletedLines.length,
			lines: deletedLines.map((text, index) => ({
				lineNumber: index + 1,
				marker: "-",
				text,
			})),
		};
	}

	const preview = buildUpdatePreview(action, cwd);
	return {
		verb: "Edited",
		path: action.path,
		movePath: action.movePath,
		added: preview.added,
		removed: preview.removed,
		lines: preview.lines,
	};
}

function buildUpdatePreview(
	action: ParsedPatchAction,
	cwd: string,
): { added: number; removed: number; lines: PreviewLine[] } {
	if (!action.lines) {
		return { added: 0, removed: 0, lines: [] };
	}

	const originalLines = readFileLines(action.path, cwd);
	let trimEndLines: string[] | undefined;
	let trimLines: string[] | undefined;
	const renderedLines: PreviewLine[] = [];
	let added = 0;
	let removed = 0;
	let searchStart = 0;
	let delta = 0;
	let index = 0;

	while (index < action.lines.length) {
		const line = action.lines[index]!;
		if (line === "*** End of File") {
			break;
		}
		if (!line.startsWith("@@")) {
			index += 1;
			continue;
		}

		index += 1;
		const normalizedSection: Array<{ marker: " " | "+" | "-"; text: string }> =
			[];
		const oldSequence: string[] = [];
		while (
			index < action.lines.length &&
			!action.lines[index]!.startsWith("@@") &&
			action.lines[index] !== "*** End of File"
		) {
			const entry = normalizePatchLine(action.lines[index]!);
			normalizedSection.push(entry);
			if (entry.marker === " " || entry.marker === "-") {
				oldSequence.push(entry.text);
			}
			index += 1;
		}

		if (normalizedSection.length === 0) {
			continue;
		}

		let sectionStart = searchStart;
		const range = /^@@ \s*-(\d+)(?:,(\d+))?\s+\+\d+(?:,\d+)?\s+@@(?:\s|$)/.exec(
			line,
		);
		const start = Number(range?.[1]) - (oldSequence.length ? 1 : 0);
		if (
			range &&
			start >= searchStart &&
			start <= originalLines.length &&
			(oldSequence.length
				? oldSequence.every((text, i) => originalLines[start + i] === text)
				: Number(range[2]) === 0)
		) {
			sectionStart = start;
		} else if (oldSequence.length > 0) {
			const exact = findExactSequence(originalLines, oldSequence, searchStart);
			if (exact !== -1) {
				sectionStart = exact;
			} else {
				trimEndLines ??= originalLines.map((value) => value.trimEnd());
				const trimEndContext = oldSequence.map((value) => value.trimEnd());
				const trimEnd = findExactSequence(
					trimEndLines,
					trimEndContext,
					searchStart,
				);
				if (trimEnd !== -1) {
					sectionStart = trimEnd;
				} else {
					trimLines ??= trimEndLines.map((value) => value.trimStart());
					const trimContext = trimEndContext.map((value) => value.trimStart());
					const trim = findExactSequence(trimLines, trimContext, searchStart);
					if (trim !== -1) {
						sectionStart = trim;
					}
				}
			}
		}

		let oldLineNumber = sectionStart + 1;
		let newLineNumber = sectionStart + 1 + delta;
		let hunkDelta = 0;

		for (const entry of normalizedSection) {
			if (entry.marker === "+") {
				added += 1;
				hunkDelta += 1;
				renderedLines.push({
					lineNumber: newLineNumber,
					marker: "+",
					text: entry.text,
				});
				newLineNumber += 1;
				continue;
			}

			if (entry.marker === "-") {
				removed += 1;
				hunkDelta -= 1;
				renderedLines.push({
					lineNumber: oldLineNumber,
					marker: "-",
					text: entry.text,
				});
				oldLineNumber += 1;
				continue;
			}

			renderedLines.push({
				lineNumber: newLineNumber,
				marker: " ",
				text: entry.text,
			});
			oldLineNumber += 1;
			newLineNumber += 1;
		}

		searchStart = sectionStart + oldSequence.length;
		delta += hunkDelta;
	}

	return { added, removed, lines: renderedLines };
}

function normalizePatchLine(rawLine: string): {
	marker: " " | "+" | "-";
	text: string;
} {
	if (rawLine.length === 0) {
		return { marker: " ", text: "" };
	}
	const first = rawLine.charCodeAt(0);
	if (first === 32) return { marker: " ", text: rawLine.slice(1) };
	if (first === 43) return { marker: "+", text: rawLine.slice(1) };
	if (first === 45) return { marker: "-", text: rawLine.slice(1) };
	return { marker: " ", text: rawLine };
}

function findExactSequence(
	lines: readonly string[],
	context: readonly string[],
	start: number,
): number {
	const limit = lines.length - context.length;
	if (limit < start) {
		return -1;
	}
	const first = context[0]!;
	for (let lineIndex = start; lineIndex <= limit; lineIndex += 1) {
		if (lines[lineIndex] !== first) {
			continue;
		}
		let matches = true;
		for (
			let contextIndex = 1;
			contextIndex < context.length;
			contextIndex += 1
		) {
			if (lines[lineIndex + contextIndex] !== context[contextIndex]) {
				matches = false;
				break;
			}
		}
		if (matches) {
			return lineIndex;
		}
	}
	return -1;
}

function countTextLines(text: string): number {
	if (text.length === 0) {
		return 0;
	}
	const end =
		text.charCodeAt(text.length - 1) === 10 ? text.length - 1 : text.length;
	let count = 1;
	for (let index = 0; index < end; index += 1) {
		if (text.charCodeAt(index) === 10) {
			count += 1;
		}
	}
	return count;
}

function countFileLines(path: string, cwd: string): number {
	try {
		const absolutePath = resolvePatchPath({ cwd, patchPath: path });
		const buffer = readFileSync(absolutePath);
		if (buffer.length === 0) {
			return 0;
		}
		const end =
			buffer[buffer.length - 1] === 10 ? buffer.length - 1 : buffer.length;
		let count = 1;
		for (let index = 0; index < end; index += 1) {
			if (buffer[index] === 10) {
				count += 1;
			}
		}
		return count;
	} catch {
		return 0;
	}
}

function readFileLines(path: string, cwd: string): string[] {
	try {
		return splitFileLines(openFileAtPath({ cwd, path }));
	} catch {
		return [];
	}
}

function splitFileLines(text: string): string[] {
	if (text.length === 0) {
		return [];
	}
	const lines = text.split(/\r\n?|\n/);
	if (lines.at(-1) === "") {
		lines.pop();
	}
	return lines;
}
