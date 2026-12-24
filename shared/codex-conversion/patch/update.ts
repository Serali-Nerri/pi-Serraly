// Derived from Codex file_update.rs, text_file.rs, and seek_sequence.rs. See LICENSE.md.
import { contextMismatch, type PatchSource } from "./failure-diagnostics.ts";
import type { Chunk } from "./parser.ts";
import { trimRustWhitespace } from "../patch-guard.ts";

function normalize(text: string): string {
	return trimRustWhitespace(text)
		.replace(/[\u2010-\u2015\u2212]/g, "-")
		.replace(/[\u2018-\u201b]/g, "'")
		.replace(/[\u201c-\u201f]/g, '"')
		.replace(/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/g, " ");
}

function seekSequence(
	lines: string[],
	pattern: string[],
	start: number,
	eof: boolean,
): number | undefined {
	if (pattern.length === 0) return start;
	if (pattern.length > lines.length) return undefined;
	const limit = lines.length - pattern.length;
	const searchStart = eof ? Math.max(limit, start) : start;
	const tiers = [
		(text: string) => text,
		(text: string) => trimRustWhitespace(text, true),
		trimRustWhitespace,
		normalize,
	];
	for (const transform of tiers) {
		for (let index = searchStart; index <= limit; index++) {
			if (
				pattern.every(
					(text, offset) =>
						transform(lines[index + offset]!) === transform(text),
				)
			)
				return index;
		}
	}
	return undefined;
}

function parseRange(
	token: string | undefined,
	sign: "-" | "+",
): [number, number] | undefined {
	if (!token?.startsWith(sign)) return undefined;
	const body = token.slice(1);
	const comma = body.indexOf(",");
	const startText = comma === -1 ? body : body.slice(0, comma);
	const countText = comma === -1 ? "1" : body.slice(comma + 1);
	if (!/^\d+$/.test(startText) || !/^\d+$/.test(countText)) return undefined;
	const start = Number(startText);
	const count = Number(countText);
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count))
		return undefined;
	return [start, count];
}

// Accept unified hunk headers inside Update File; the parser already separated the body.
function numberedHeader(context: string): [number, number] | undefined {
	const tokens = context.split(/[ \t\n\f\r]+/).filter(Boolean);
	const oldRange = parseRange(tokens[0], "-");
	if (!oldRange || !parseRange(tokens[1], "+") || tokens[2] !== "@@")
		return undefined;
	return oldRange;
}

function numberedPosition(
	source: PatchSource,
	chunk: Chunk,
	[start, count]: [number, number],
	cursor: number,
): number {
	const { lines, path } = source;
	const old = chunk.oldLines;
	if (old.length === 0) {
		// A zero-length range names the line *before* the insertion.
		if (
			count === 0 &&
			start >= cursor &&
			start <= lines.length &&
			(!chunk.eof || start === lines.length)
		)
			return start;
		throw new Error(
			`Invalid insertion in ${path}: use -N,0 after line N or include unchanged context`,
		);
	}
	if (count === 0 || start <= cursor)
		throw new Error(
			`Invalid old range in ${path}: expected a nonempty hunk after line ${cursor}`,
		);
	// A final blank context row can stand for the line terminator. Accept that
	// shorter match only at physical EOF, never as an empty anchor.
	const lastContext = chunk.contextLines.at(-1);
	const eofBody =
		old.at(-1) === "" &&
		old.length > 1 &&
		lastContext !== undefined &&
		lastContext.old === old.length - 1 &&
		lastContext.new + 1 === chunk.newLines.length
			? old.slice(0, -1)
			: undefined;
	const matchesAt = (i: number): boolean => {
		if (i < 0 || i > lines.length) return false;
		const tailLength = lines.length - i;
		if (
			(!chunk.eof || tailLength === old.length) &&
			tailLength >= old.length &&
			old.every((line, offset) => lines[i + offset] === line)
		)
			return true;
		return (
			eofBody !== undefined &&
			tailLength === eofBody.length &&
			eofBody.every((line, offset) => lines[i + offset] === line)
		);
	};
	if (matchesAt(start - 1)) return start - 1;
	// A stale location is safe to relocate only when the body is unambiguous.
	let first: number | undefined;
	for (let i = 0; i < lines.length; i++) {
		if (!matchesAt(i)) continue;
		if (first === undefined) {
			first = i;
			if (i < cursor) break;
		} else {
			throw new Error(
				`Ambiguous or overlapping hunk in ${path}: check line ${start} or include more context`,
			);
		}
	}
	if (first === undefined) throw contextMismatch(source, old);
	if (first < cursor)
		throw new Error(
			`Ambiguous or overlapping hunk in ${path}: check line ${start} or include more context`,
		);
	return first;
}

type Replacement = { start: number; oldLength: number; newLines: string[] };
function computeReplacements(
	source: PatchSource,
	chunks: Chunk[],
): Replacement[] {
	const { lines } = source;
	const replacements: Replacement[] = [];
	let lineIndex = 0;
	for (const chunk of chunks) {
		const range =
			chunk.context !== undefined ? numberedHeader(chunk.context) : undefined;
		if (range !== undefined) {
			lineIndex = numberedPosition(source, chunk, range, lineIndex);
			if (chunk.oldLines.length === 0) {
				replacements.push({
					start: lineIndex,
					oldLength: 0,
					newLines: chunk.newLines,
				});
				continue;
			}
		} else if (chunk.context !== undefined) {
			const index = seekSequence(lines, [chunk.context], lineIndex, false);
			if (index === undefined) throw contextMismatch(source, chunk.context);
			lineIndex = index + 1;
		}
		if (chunk.oldLines.length === 0) {
			replacements.push({
				start: lines.length,
				oldLength: 0,
				newLines: chunk.newLines,
			});
			continue;
		}
		let pattern = chunk.oldLines;
		let newLines = chunk.newLines;
		let found = seekSequence(lines, pattern, lineIndex, chunk.eof);
		if (found === undefined && pattern.at(-1) === "") {
			pattern = pattern.slice(0, -1);
			if (newLines.at(-1) === "") newLines = newLines.slice(0, -1);
			found = seekSequence(lines, pattern, lineIndex, chunk.eof);
		}
		if (found === undefined) throw contextMismatch(source, chunk.oldLines);
		let oldStart = 0;
		let newStart = 0;
		for (const context of chunk.contextLines) {
			if (context.old >= pattern.length || context.new >= newLines.length)
				break;
			if (oldStart !== context.old || newStart !== context.new) {
				replacements.push({
					start: found + oldStart,
					oldLength: context.old - oldStart,
					newLines: newLines.slice(newStart, context.new),
				});
			}
			oldStart = context.old + 1;
			newStart = context.new + 1;
		}
		if (oldStart !== pattern.length || newStart !== newLines.length) {
			replacements.push({
				start: found + oldStart,
				oldLength: pattern.length - oldStart,
				newLines: newLines.slice(newStart),
			});
		}
		lineIndex = found + pattern.length;
	}
	return replacements.sort((a, b) => a.start - b.start);
}

export function updateContents(
	contents: string,
	path: string,
	chunks: Chunk[],
): string {
	const lines: { text: string; ending: string | undefined }[] = [];
	let preferredEnding: string | undefined;
	let cursor = 0;
	for (const match of contents.matchAll(/\r\n|\r|\n/g)) {
		preferredEnding ??= match[0];
		lines.push({ text: contents.slice(cursor, match.index), ending: match[0] });
		cursor = match.index + match[0].length;
	}
	if (cursor < contents.length)
		lines.push({ text: contents.slice(cursor), ending: undefined });
	preferredEnding ??= "\n";
	const replacements = computeReplacements(
		{ path, contents, lines: lines.map((line) => line.text) },
		chunks,
	);
	const output: typeof lines = [];
	let sourceIndex = 0;
	for (const replacement of replacements) {
		// SourceFile's consuming iterator defines ordering, including equal-index insertions.
		const unchanged = Math.max(0, replacement.start - sourceIndex);
		for (const line of lines.slice(sourceIndex, sourceIndex + unchanged))
			output.push(line);
		sourceIndex += unchanged + replacement.oldLength;
		for (const text of replacement.newLines)
			output.push({ text, ending: preferredEnding });
	}
	for (const line of lines.slice(sourceIndex)) output.push(line);
	// The native helper always terminates resulting lines, even if the input did not.
	return output
		.map((line) => line.text + (line.ending ?? preferredEnding))
		.join("");
}
