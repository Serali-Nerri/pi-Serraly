// TypeScript translation of OpenAI Codex's parser.rs and streaming_parser.rs.
// Source revisions and license notices are recorded in LICENSE.md.
import {
	patchHeaders,
	patchLines,
	trimRustWhitespace,
} from "../patch-guard.ts";
import { ADD_FILE_HINT } from "../patch-diagnostics.ts";
import { PatchDiagnostic } from "./failure-diagnostics.ts";

export type Chunk = {
	context: string | undefined;
	oldLines: string[];
	newLines: string[];
	contextLines: { old: number; new: number }[];
	eof: boolean;
};
export type Action =
	| { type: "add"; path: string; contents: string }
	| { type: "delete"; path: string }
	| {
			type: "update";
			path: string;
			movePath: string | undefined;
			chunks: Chunk[];
			line: number;
	  };
export type ParsedPatch = {
	actions: Action[];
	environmentId: string | undefined;
};
function invalidPatch(message: string): never {
	throw new Error(`invalid patch: ${message}`);
}
function invalidHunk(line: number, message: string, hint?: string): never {
	const raw = `invalid hunk at line ${line}, ${message}`;
	if (hint) throw new PatchDiagnostic(raw, `${raw}\nHint: ${hint}`);
	throw new Error(raw);
}
function unexpected(line: number, text: string): never {
	return invalidHunk(
		line,
		`Unexpected line found in update hunk: '${text}'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)`,
	);
}
function emptyChunk(chunk: Chunk | undefined): boolean {
	return (
		chunk !== undefined &&
		chunk.oldLines.length === 0 &&
		chunk.newLines.length === 0
	);
}
function ensureUpdate(
	action: Action | undefined,
	line: number,
	text: string,
): void {
	if (action?.type !== "update") return;
	if (action.chunks.length === 0)
		invalidHunk(
			action.line,
			`Update file hunk for path '${action.path}' is empty`,
		);
	if (emptyChunk(action.chunks.at(-1))) {
		if (text === "*** End Patch")
			invalidHunk(line, "Update hunk does not contain any lines");
		unexpected(line, text);
	}
}
export function parsePatch(input: string): ParsedPatch {
	const lines = patchLines(input);
	if (typeof lines === "string") invalidPatch(lines);
	const actions: Action[] = [];
	let environmentId: string | undefined;
	let ended = false;
	for (let index = 1; index < lines.length; index++) {
		// push_delta strips one CR again after parse_patch's str::lines + join.
		let original = lines[index]!;
		if (index < lines.length - 1 && original.endsWith("\r"))
			original = original.slice(0, -1);
		const line = index + 1;
		const action = actions.at(-1);
		const trimmed = trimRustWhitespace(original);
		const marker =
			action?.type === "update" ? trimRustWhitespace(original, true) : trimmed;
		// finish() checks the last buffered marker before consulting the streaming mode.
		if (index === lines.length - 1 && trimmed === "*** End Patch") {
			ensureUpdate(action, line, "*** End Patch");
			ended = true;
			continue;
		}
		if (ended) {
			if (trimmed !== "")
				invalidPatch("The last line of the patch must be '*** End Patch'");
			continue;
		}
		if (marker === "*** End Patch") {
			ensureUpdate(action, line, "*** End Patch");
			ended = true;
			continue;
		}
		if (action === undefined && marker.startsWith("*** Environment ID:")) {
			if (environmentId !== undefined)
				invalidPatch(
					"apply_patch environment_id cannot be specified more than once",
				);
			environmentId = trimRustWhitespace(
				marker.slice("*** Environment ID:".length),
			);
			if (!environmentId)
				invalidPatch("apply_patch environment_id cannot be empty");
			continue;
		}
		let headerFound = false;
		for (const [prefix, type] of patchHeaders) {
			if (!marker.startsWith(prefix)) continue;
			ensureUpdate(action, line, marker);
			const path = marker.slice(prefix.length);
			if (type === "add") actions.push({ type, path, contents: "" });
			else if (type === "delete") actions.push({ type, path });
			else actions.push({ type, path, movePath: undefined, chunks: [], line });
			headerFound = true;
			break;
		}
		if (headerFound) continue;
		if (action?.type === "add" && original.startsWith("+")) {
			action.contents += `${original.slice(1)}\n`;
			continue;
		}
		if (action?.type !== "update") {
			invalidHunk(
				line,
				`'${trimmed}' is not a valid hunk header. Valid hunk headers: '*** Add File: {path}', '*** Delete File: {path}', '*** Update File: {path}'`,
				action?.type === "add" ? ADD_FILE_HINT : undefined,
			);
		}
		let chunk = action.chunks.at(-1);
		const isContextMarker = marker === "@@" || marker.startsWith("@@ ");
		if (chunk?.eof) {
			if (marker === "") continue;
			if (!isContextMarker)
				invalidHunk(
					line,
					`Expected update hunk to start with a @@ context marker, got: '${original}'`,
				);
		}
		if (
			action.chunks.length === 0 &&
			action.movePath === undefined &&
			marker.startsWith("*** Move to: ")
		) {
			action.movePath = marker.slice("*** Move to: ".length);
			continue;
		}
		if (isContextMarker) {
			if (emptyChunk(chunk)) unexpected(line, original);
			action.chunks.push({
				context: marker.startsWith("@@ ") ? marker.slice(3) : undefined,
				oldLines: [],
				newLines: [],
				contextLines: [],
				eof: false,
			});
			continue;
		}
		if (marker === "*** End of File") {
			if (emptyChunk(chunk))
				invalidHunk(line, "Update hunk does not contain any lines");
			if (chunk !== undefined) chunk.eof = true;
			continue;
		}
		if (original === "" || /^[ +-]/.test(original)) {
			if (chunk === undefined) {
				chunk = {
					context: undefined,
					oldLines: [],
					newLines: [],
					contextLines: [],
					eof: false,
				};
				action.chunks.push(chunk);
			}
			const value = original.slice(1);
			if (original === "" || original.startsWith(" ")) {
				chunk.contextLines.push({
					old: chunk.oldLines.length,
					new: chunk.newLines.length,
				});
				chunk.oldLines.push(value);
				chunk.newLines.push(value);
			} else if (original.startsWith("+")) chunk.newLines.push(value);
			else chunk.oldLines.push(value);
			continue;
		}
		if (chunk !== undefined && !emptyChunk(chunk))
			invalidHunk(
				line,
				`Expected update hunk to start with a @@ context marker, got: '${original}'`,
			);
		unexpected(line, original);
	}
	if (!ended)
		invalidPatch("The last line of the patch must be '*** End Patch'");
	return { actions, environmentId };
}
