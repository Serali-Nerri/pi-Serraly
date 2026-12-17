import { randomBytes } from "node:crypto";

const DEFAULT_MAX_OUTPUT_TOKENS = 10_000;

export interface ExecOutputSessionState {
	buffer: string;
	bufferStartOffset: number;
	emittedOffset: number;
	unreadGapOffset?: number | undefined;
}

function maxCharsForTokens(
	maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS,
): number {
	return Math.max(256, maxOutputTokens * 4);
}

// oxlint-disable-next-line no-control-regex -- Intentionally matches terminal controls or rejects control characters at the boundary.
const OSC_SEQUENCE_RE = /\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g;
// oxlint-disable-next-line no-control-regex -- Intentionally matches terminal controls or rejects control characters at the boundary.
const CSI_SEQUENCE_RE = /\u001B\[[0-?]*[ -/]*[@-~]/g;
// oxlint-disable-next-line no-control-regex -- Intentionally matches terminal controls or rejects control characters at the boundary.
const ESC_TWO_BYTE_RE = /\u001B[@-_]/g;
const BINARY_CONTROL_CHAR_RE =
	// oxlint-disable-next-line no-control-regex -- Intentionally strips disallowed binary control bytes while preserving tab/LF/CR.
	/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFF9-\uFFFB]/;
const BINARY_CONTROL_CHARS_GLOBAL_RE =
	// oxlint-disable-next-line no-control-regex -- Intentionally strips disallowed binary control bytes while preserving tab/LF/CR.
	/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFF9-\uFFFB]+/g;
// oxlint-disable-next-line no-control-regex -- Fast-path check for control characters handled or stripped by terminal rendering.
const TERMINAL_CONTROL_OR_EDIT_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;

function stripDcsSequences(text: string): string {
	if (!text.includes("\u001B\\")) return text;
	let result = "";
	let cursor = 0;
	let searchFrom = 0;
	while (searchFrom < text.length) {
		const esc = text.indexOf("\u001B", searchFrom);
		if (esc === -1 || esc + 1 >= text.length) break;
		const next = text.charCodeAt(esc + 1);
		// 'P' (80), '_' (95), 'X' (88), '^' (94)
		if (next === 80 || next === 95 || next === 88 || next === 94) {
			const st = text.indexOf("\u001B\\", esc + 2);
			if (st === -1) break;
			result += text.slice(cursor, esc);
			cursor = st + 2;
			searchFrom = cursor;
		} else {
			searchFrom = esc + 1;
		}
	}
	if (cursor === 0) return text;
	return result + text.slice(cursor);
}

function stripTerminalControlSequences(text: string): string {
	if (!text.includes("\u001B")) return text;
	let stripped = text.includes("\u001B]")
		? text.replace(OSC_SEQUENCE_RE, "")
		: text;
	stripped = stripDcsSequences(stripped);
	if (!stripped.includes("\u001B")) return stripped;
	return stripped
		.replace(CSI_SEQUENCE_RE, "")
		.replace(ESC_TWO_BYTE_RE, "")
		.replaceAll("\u001B", "");
}

function sanitizeBinaryOutput(text: string): string {
	if (!BINARY_CONTROL_CHAR_RE.test(text)) return text;
	return text.replace(BINARY_CONTROL_CHARS_GLOBAL_RE, "");
}

export function normalizePipeOutput(text: string): string {
	let normalized = text.includes("\u001B")
		? stripTerminalControlSequences(text)
		: text;
	normalized = sanitizeBinaryOutput(normalized);
	if (normalized.includes("\r")) {
		normalized = normalized.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	}
	return normalized;
}

export function renderTerminalOutput(text: string): string {
	if (!TERMINAL_CONTROL_OR_EDIT_RE.test(text)) return text;
	const stripped = stripTerminalControlSequences(text);
	if (!TERMINAL_CONTROL_OR_EDIT_RE.test(stripped)) return stripped;
	let committed = "";
	let line: string[] = [];
	let cursor = 0;

	for (const char of stripped) {
		const code = char.codePointAt(0);
		if (
			code === undefined ||
			(code < 0x20 &&
				char !== "\t" &&
				char !== "\n" &&
				char !== "\r" &&
				char !== "\b") ||
			(code >= 0x7f && code <= 0x9f)
		)
			continue;
		if (char === "\r") {
			cursor = 0;
			continue;
		}
		if (char === "\n") {
			committed += `${line.join("")}\n`;
			line = [];
			cursor = 0;
			continue;
		}
		if (char === "\b") {
			cursor = Math.max(0, cursor - 1);
			continue;
		}
		if (cursor > line.length)
			line.push(...Array.from({ length: cursor - line.length }, () => " "));
		line[cursor] = char;
		cursor += 1;
	}

	return committed + line.join("");
}

export function truncateToTail(
	text: string,
	maxChars: number,
): { output: string; removed: number } {
	let start = Math.max(0, text.length - maxChars);
	if (start > 0 && start < text.length) {
		const code = text.charCodeAt(start);
		if (code >= 0xdc00 && code <= 0xdfff) start += 1;
	}
	return { output: text.slice(start), removed: start };
}

export function sliceTailLines(
	text: string,
	maxLines: number,
): { text: string; truncated: boolean } {
	if (maxLines <= 0) return { text: "", truncated: text.length > 0 };
	let pos = text.length;
	let linesFound = 0;
	while (pos > 0) {
		const nl = text.lastIndexOf("\n", pos - 1);
		if (nl === -1) return { text, truncated: false };
		linesFound += 1;
		if (linesFound >= maxLines) {
			return { text: text.slice(nl + 1), truncated: true };
		}
		pos = nl;
	}
	return { text, truncated: false };
}

export function generateChunkId(): string {
	return randomBytes(3).toString("hex");
}

export function truncateOutput(
	text: string,
	maxOutputTokens?: number,
	originalCharCount: number | null = text.length,
): {
	output: string;
	original_token_count?: number | undefined;
	truncated?: true | undefined;
} {
	if (text.length === 0 && originalCharCount === 0) return { output: "" };
	const maxChars = maxCharsForTokens(maxOutputTokens);
	const output =
		text.length <= maxChars ? text : truncateToTail(text, maxChars).output;
	// The native ring reports missing chunks, not their byte lengths.
	if (originalCharCount === null) return { output, truncated: true };
	return {
		output,
		original_token_count: Math.ceil(
			Math.max(text.length, originalCharCount) / 4,
		),
		...(output.length < originalCharCount ? { truncated: true } : {}),
	};
}

function outputSince(
	session: ExecOutputSessionState,
	offset: number,
): { text: string; originalCharCount: number | null } {
	const endOffset = session.bufferStartOffset + session.buffer.length;
	const startOffset = Math.max(offset, session.bufferStartOffset);
	return {
		text: session.buffer.slice(startOffset - session.bufferStartOffset),
		originalCharCount:
			session.unreadGapOffset !== undefined && session.unreadGapOffset >= offset
				? null
				: Math.max(0, endOffset - offset),
	};
}

export function consumeOutput(
	session: ExecOutputSessionState,
	maxOutputTokens?: number,
): ReturnType<typeof truncateOutput> {
	const result = peekUnconsumedOutput(session, maxOutputTokens);
	session.emittedOffset = session.bufferStartOffset + session.buffer.length;
	session.unreadGapOffset = undefined;
	return result;
}

export function peekUnconsumedOutput(
	session: ExecOutputSessionState,
	maxOutputTokens?: number,
): ReturnType<typeof truncateOutput> {
	return peekOutputSince(session, session.emittedOffset, maxOutputTokens);
}

export function peekOutputSince(
	session: ExecOutputSessionState,
	baselineOffset: number,
	maxOutputTokens?: number,
): ReturnType<typeof truncateOutput> {
	const output = outputSince(session, baselineOffset);
	return truncateOutput(output.text, maxOutputTokens, output.originalCharCount);
}
