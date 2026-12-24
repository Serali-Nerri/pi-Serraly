import type { AssistantMessage } from "@earendil-works/pi-ai";
import { stripTerminalSequences } from "@earendil-works/pi-tui";

type ThinkingContent = Readonly<AssistantMessage["content"]>;

export interface SummaryPart {
	title: string;
	body: string;
}

interface ThinkingRun {
	start: number;
	fullText: string;
	blocks: {
		contentIndex: number;
		live: SummaryPart | undefined;
		structured: SummaryPart | undefined;
	}[];
}

export interface ReasoningMemo {
	sources: {
		contentIndex: number;
		thinking: string;
		signature: string | undefined;
	}[];
	runs: ThinkingRun[];
}

interface DurationData {
	messageTimestamp: number;
	contentIndex: number;
	durationMs: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

// oxlint-disable-next-line eslint/no-control-regex -- Strip controls left after ANSI sequences are removed, keeping tabs and newlines.
const RESIDUAL_CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

export function sanitizeThinkingText(text: string): string {
	return stripTerminalSequences(text).replace(RESIDUAL_CONTROL, "");
}

function parseSummaryPartSanitized(text: string): SummaryPart | undefined {
	const match =
		/^\s*\*\*([^\n]+?)\*\*[ \t]*(?:\r?\n(?:\r?\n)?([\s\S]*))?\s*$/.exec(text);
	const title = match?.[1]?.trim();
	if (!title) return undefined;
	return { title, body: match?.[2]?.trim() ?? "" };
}

function parseSummaryPart(text: string): SummaryPart | undefined {
	return parseSummaryPartSanitized(sanitizeThinkingText(text));
}

function parseLatestStreamingSummarySanitized(
	text: string,
): SummaryPart | undefined {
	const pattern = /(?:^|\r?\n)\s*\*\*([^\n*]+?)\*\*[ \t]*(?:\r?\n)?/g;
	let last: RegExpExecArray | undefined;
	for (const match of text.matchAll(pattern)) last = match;
	if (!last) return parseSummaryPartSanitized(text);
	const title = last[1]?.trim();
	if (!title) return undefined;
	const bodyStart = (last.index ?? 0) + (last[0]?.length ?? 0);
	return { title, body: text.slice(bodyStart).trim() };
}

function getLatestOpenAiSummary(
	signature: string | undefined,
): SummaryPart | undefined {
	if (!signature) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(signature);
	} catch {
		return undefined;
	}
	if (
		!isRecord(parsed) ||
		parsed["type"] !== "reasoning" ||
		!Array.isArray(parsed["summary"])
	)
		return undefined;
	const summary = parsed["summary"];
	for (let index = summary.length - 1; index >= 0; index -= 1) {
		const part = summary[index];
		if (
			!isRecord(part) ||
			part["type"] !== "summary_text" ||
			typeof part["text"] !== "string"
		)
			continue;
		const parsedPart = parseSummaryPart(part["text"]);
		if (parsedPart) return parsedPart;
	}
	return undefined;
}

export function collectThinkingRuns(
	content: ThinkingContent,
	previous: ReasoningMemo | undefined,
): ReasoningMemo {
	if (previous) {
		let sourceIndex = 0;
		let unchanged = true;
		for (let index = 0; index < content.length; index += 1) {
			const block = content[index];
			if (block?.type !== "thinking") continue;
			const source = previous.sources[sourceIndex];
			if (
				!source ||
				source.contentIndex !== index ||
				source.thinking !== block.thinking ||
				source.signature !== block.thinkingSignature
			) {
				unchanged = false;
				break;
			}
			sourceIndex += 1;
		}
		if (unchanged && sourceIndex === previous.sources.length) return previous;
	}
	const sources: ReasoningMemo["sources"] = [];
	const runs: ThinkingRun[] = [];
	for (let index = 0; index < content.length;) {
		if (content[index]?.type !== "thinking") {
			index += 1;
			continue;
		}
		const start = index;
		const blocks: string[] = [];
		const summaries: ThinkingRun["blocks"] = [];
		while (index < content.length && content[index]?.type === "thinking") {
			const block = content[index];
			if (block?.type === "thinking") {
				sources.push({
					contentIndex: index,
					thinking: block.thinking,
					signature: block.thinkingSignature,
				});
				const text = sanitizeThinkingText(block.thinking).trim();
				if (text) {
					blocks.push(text);
					summaries.push({
						contentIndex: index,
						live: parseLatestStreamingSummarySanitized(text),
						structured: getLatestOpenAiSummary(block.thinkingSignature),
					});
				}
			}
			index += 1;
		}
		if (blocks.length > 0)
			runs.push({
				start,
				fullText: blocks.join("\n\n"),
				blocks: summaries,
			});
	}
	return { sources, runs };
}

export function summarizeRun(
	run: ThinkingRun,
	activeContentIndex: number | undefined,
): SummaryPart | undefined {
	let summary: SummaryPart | undefined;
	for (const block of run.blocks) {
		if (block.contentIndex === activeContentIndex)
			summary = block.live ?? block.structured ?? summary;
		else summary = block.structured ?? block.live ?? summary;
	}
	return summary;
}

export function durationKey(
	messageTimestamp: number,
	runStart: number,
): string {
	return `${messageTimestamp}:${runStart}`;
}

export function readDurationData(value: unknown): DurationData | undefined {
	if (!isRecord(value)) return undefined;
	const messageTimestamp = value["messageTimestamp"];
	const contentIndex = value["contentIndex"];
	const durationMs = value["durationMs"];
	if (
		typeof messageTimestamp !== "number" ||
		!Number.isFinite(messageTimestamp)
	)
		return undefined;
	if (
		typeof contentIndex !== "number" ||
		!Number.isInteger(contentIndex) ||
		contentIndex < 0
	)
		return undefined;
	if (
		typeof durationMs !== "number" ||
		!Number.isFinite(durationMs) ||
		durationMs < 1
	)
		return undefined;
	return { messageTimestamp, contentIndex, durationMs };
}

export function thinkingRunStart(
	content: ThinkingContent,
	index: number,
): number | undefined {
	if (!Number.isInteger(index) || index < 0 || index >= content.length)
		return undefined;
	if (content[index]?.type !== "thinking") return undefined;
	let start = index;
	while (start > 0 && content[start - 1]?.type === "thinking") start -= 1;
	return start;
}
