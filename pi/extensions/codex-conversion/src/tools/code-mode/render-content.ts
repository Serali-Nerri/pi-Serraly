import { stripVTControlCharacters } from "node:util";
import {
	type KeybindingHints,
	truncateToVisualLines,
} from "@earendil-works/pi-coding-agent";
import { type Component, Text } from "@earendil-works/pi-tui";
import {
	type RenderedImage,
	renderTextWithImages,
} from "../../ui/tool-rendering/media.ts";
import type { CodeModeRenderTheme } from "./types.js";

export type { RenderedImage } from "../../ui/tool-rendering/media.ts";

export interface RenderedToolContent {
	type: string;
	text?: string | undefined;
	data?: string | undefined;
	mimeType?: string | undefined;
}

const PREVIEW_MAX_LINES = 5;
/** Horizontal padding shared by code mode text and previews. */
const OUTPUT_PADDING_X = 4;
const PREVIEW_MAX_TAIL_CHARS = 4_000;
const PREVIEW_ANSI_SCAN_LIMIT = 16_384;
const ESC_CSI = "\x1b[";

/** Summarize cell output when the display mode hides its body. */
export function hiddenOutputHint(
	text: string,
	theme: CodeModeRenderTheme,
	hints?: Partial<KeybindingHints>,
): string {
	if (!text) return "";
	const lines = isWhitespaceOnly(text) ? 0 : countLogicalLines(text);
	return theme.fg(
		"muted",
		`... (${lines} ${lines === 1 ? "line" : "lines"}, ${expandHint(hints)})`,
	);
}

/** Show the last few wrapped output rows and account for hidden output. */
export function renderOutputPreview(
	text: string,
	theme: CodeModeRenderTheme,
	tone: string,
	hints?: Partial<KeybindingHints>,
	maxLines = PREVIEW_MAX_LINES,
): Component | undefined {
	// Skip blank output before the theme can give it a nonempty ANSI representation.
	if (isWhitespaceOnly(text)) return undefined;
	// Bound the text before layout so resizing never wraps the entire result.
	const { tail, clipped } = boundPreviewTail(theme.fg(tone, text));
	let cached: { width: number; lines: readonly string[] } | undefined;
	return {
		render(width) {
			if (cached?.width === width) return cached.lines;
			// Return Pi's padded rows directly at the available width.
			const { visualLines, skippedCount } = truncateToVisualLines(
				tail,
				maxLines,
				width,
				OUTPUT_PADDING_X,
			);
			let lines = visualLines;
			if (clipped || skippedCount > 0) {
				const hidden = clipped
					? "more output"
					: `${skippedCount} more ${skippedCount === 1 ? "line" : "lines"}`;
				const hint = theme.fg("muted", `... (${hidden}, ${expandHint(hints)})`);
				lines = [
					...new Text(hint, OUTPUT_PADDING_X, 0).render(width),
					...visualLines,
				];
			}
			cached = { width, lines };
			return lines;
		},
		invalidate() {
			cached = undefined;
		},
	};
}

function isWhitespaceOnly(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (
			code !== 32 &&
			code !== 9 &&
			code !== 10 &&
			code !== 13 &&
			code !== 11 &&
			code !== 12 &&
			code !== 0xa0 &&
			(code < 0x2000 || code > 0x200a) &&
			code !== 0xfeff
		)
			return false;
	}
	return true;
}

function countLogicalLines(text: string): number {
	let count = 1;
	for (
		let pos = text.indexOf("\n");
		pos !== -1;
		pos = text.indexOf("\n", pos + 1)
	)
		count++;
	return count;
}

function sgrEndAt(text: string, start: number, limit: number): number {
	if (
		start + 2 >= limit ||
		text.charCodeAt(start) !== 27 ||
		text.charCodeAt(start + 1) !== 91
	)
		return -1;
	let i = start + 2;
	while (i < limit) {
		const code = text.charCodeAt(i);
		if ((code >= 48 && code <= 57) || code === 59) {
			i += 1;
			continue;
		}
		return code === 109 ? i + 1 : -1;
	}
	return -1;
}

function leadingAnsiPrefix(text: string, sliceStart: number): string {
	if (sliceStart <= 0) return "";
	const lastEsc = text.lastIndexOf(ESC_CSI, sliceStart - 1);
	if (lastEsc === -1) return "";
	if (lastEsc === 0) {
		const end = sgrEndAt(text, 0, sliceStart);
		return end > 0 ? text.slice(0, end) : "";
	}
	const reset0 = text.lastIndexOf("\x1b[0m", sliceStart - 1);
	const resetShort = text.lastIndexOf("\x1b[m", sliceStart - 1);
	let start = 0;
	if (reset0 >= resetShort && reset0 >= 0) start = reset0 + 4;
	else if (resetShort >= 0) start = resetShort + 3;
	if (sliceStart - start > PREVIEW_ANSI_SCAN_LIMIT) {
		const outerEnd = sgrEndAt(text, 0, sliceStart);
		const outer = outerEnd > 0 ? text.slice(0, outerEnd) : "";
		const lastEnd = sgrEndAt(text, lastEsc, sliceStart);
		const last = lastEnd > 0 ? text.slice(lastEsc, lastEnd) : "";
		if (outer && last && outer !== last) return `${outer}${last}`;
		return last || outer;
	}
	let prefix = "";
	while (start < sliceStart) {
		const esc = text.indexOf(ESC_CSI, start);
		if (esc === -1 || esc >= sliceStart) break;
		const end = sgrEndAt(text, esc, sliceStart);
		if (end > 0) {
			prefix += text.slice(esc, end);
			start = end;
		} else {
			start = esc + 2;
		}
	}
	return prefix;
}

function boundPreviewTail(text: string): { tail: string; clipped: boolean } {
	let limit = PREVIEW_MAX_TAIL_CHARS;
	if (text.length > limit && text.includes("\x1b")) {
		// Allow extra space for colour codes. If even that window is mostly
		// escapes, keep the text rather than clipping visible characters.
		if (
			text.length > PREVIEW_ANSI_SCAN_LIMIT &&
			stripVTControlCharacters(text.slice(-PREVIEW_ANSI_SCAN_LIMIT)).length <
				limit
		)
			text = stripVTControlCharacters(text);
		else limit = PREVIEW_ANSI_SCAN_LIMIT;
	}
	if (text.length <= limit) return { tail: text, clipped: false };
	let cut = text.length - limit;
	const code = text.charCodeAt(cut);
	if (code >= 0xdc00 && code <= 0xdfff) cut += 1;
	const prevEsc = text.lastIndexOf(ESC_CSI, cut);
	if (prevEsc !== -1 && cut - prevEsc < 32) {
		const end = sgrEndAt(text, prevEsc, text.length);
		if (end > cut) cut = end;
	}
	return {
		tail: leadingAnsiPrefix(text, cut) + text.slice(cut),
		clipped: true,
	};
}

export function expandHint(hints?: Partial<KeybindingHints>): string {
	return (
		hints?.keyHint?.("app.tools.expand", "to expand") ?? "expand tool details"
	);
}

/** Lay out code mode text or a width-aware preview above its images. */
export function renderTextAndImages(
	text: string | Component | undefined,
	images: Array<RenderedToolContent & { data: string; mimeType: string }>,
	theme: CodeModeRenderTheme,
	imageCache: RenderedImage[] = [],
): Component {
	return renderTextWithImages(text, images, theme, {
		paddingX: OUTPUT_PADDING_X,
		maxHeightCells: 20,
		imageCache,
	});
}
