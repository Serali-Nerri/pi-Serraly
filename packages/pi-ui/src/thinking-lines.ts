import {
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

const PREVIEW_BUDGET_LIMIT = 16_000;
const graphemeSegmenter = new Intl.Segmenter(undefined, {
	granularity: "grapheme",
});

export interface PreviewResult {
	lines: string[];
	truncated: boolean;
}

export interface LineBudget {
	width: number;
	inset: number;
	available: number;
}

export interface HeadingTitle {
	text: string;
	tone: "thinking" | "strong";
	offsets: number[] | undefined;
}

interface HeadingSegment {
	text: string;
	tone: HeadingTitle["tone"] | "highlight" | "dim";
}

export function lineBudget(width: number, padding: number): LineBudget {
	const safeWidth = Math.max(1, Math.floor(width));
	const inset = Math.min(padding, Math.max(0, Math.floor((safeWidth - 1) / 2)));
	return {
		width: safeWidth,
		inset,
		available: Math.max(1, safeWidth - inset * 2),
	};
}

export function prepareTitle(
	title: string | undefined,
	label: string,
	available: number,
	live: boolean,
): HeadingTitle {
	const text = stripTerminalSequences(
		truncateToWidth(title ?? label, available),
	);
	return {
		text,
		tone: title === undefined ? "thinking" : "strong",
		offsets: live
			? Array.from(graphemeSegmenter.segment(text), ({ index }) => index)
			: undefined,
	};
}

export function makePreview(
	body: string,
	available: number,
	previewLines: number,
): PreviewResult {
	if (!body || previewLines === 0)
		return { lines: [], truncated: body.length > 0 };
	const budget = Math.min(
		PREVIEW_BUDGET_LIMIT,
		Math.max(2000, available * (previewLines + 2)),
	);
	let source = body;
	let cut = 0;
	if (source.length > budget) {
		cut = source.length - budget;
		const newline = source.indexOf("\n", cut);
		source = newline === -1 ? source.slice(cut) : source.slice(newline + 1);
	}
	source = source.replace(/\t/g, "   ");
	const wrapped = source.length > 0 ? wrapTextWithAnsi(source, available) : [];
	return {
		lines: wrapped.slice(-previewLines),
		truncated: cut > 0 || wrapped.length > previewLines,
	};
}

function formatDuration(durationMs: number): string {
	if (durationMs < 1000) return `${Math.max(1, Math.round(durationMs))}ms`;
	const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (minutes === 0) return `${seconds}s`;
	if (seconds === 0) return `${minutes}m`;
	return `${minutes}m ${seconds}s`;
}

export function fitLine(
	line: string,
	{ width, inset, available }: LineBudget,
): string {
	const clipped = truncateToWidth(line, available);
	const padding = Math.max(0, width - inset - visibleWidth(clipped));
	return `${" ".repeat(inset)}${clipped}${" ".repeat(padding)}`;
}

export function headingSegments(
	title: HeadingTitle | undefined,
	durationMs: number | undefined,
	frame: number,
	truncated: boolean,
): HeadingSegment[] {
	const segments: HeadingSegment[] = [];
	const duration =
		durationMs === undefined ? undefined : formatDuration(durationMs);
	if (title?.offsets) {
		const { text, tone, offsets } = title;
		const highlightWidth = Math.max(
			1,
			Math.min(5, Math.ceil(offsets.length * 0.28)),
		);
		const end = frame % (offsets.length + highlightWidth);
		const from = offsets[Math.max(0, end - highlightWidth)] ?? 0;
		const to = offsets[end] ?? text.length;
		if (from > 0) segments.push({ text: text.slice(0, from), tone });
		if (to > from)
			segments.push({ text: text.slice(from, to), tone: "highlight" });
		if (to < text.length) segments.push({ text: text.slice(to), tone });
	} else if (title) {
		segments.push(title);
	} else {
		segments.push({
			text: duration ? `Thought for ${duration}` : "Thought",
			tone: "thinking",
		});
	}
	if (title && duration) {
		segments.push({ text: ` · ${duration}`, tone: "dim" });
	}
	if (truncated) segments.push({ text: " • click to expand", tone: "dim" });
	return segments;
}
