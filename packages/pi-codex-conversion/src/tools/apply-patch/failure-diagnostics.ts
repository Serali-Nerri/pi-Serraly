import { readFile, stat } from "node:fs/promises";
import { resolvePatchPath } from "../../patch/paths.ts";
import type { ExecutePatchResult } from "../../patch/types.ts";

const MAX_DIAGNOSTIC_FILE_BYTES = 512 * 1024;
const MAX_SNIPPET_LINES = 9;
const MAX_SNIPPET_LINE_CHARS = 200;
const UNIFIED_DIFF_CONTEXT = /^-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?(?:\s+@@.*)?$/;
const UNIFIED_DIFF_HEADER = /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/m;

interface PatchCauseDiagnosis {
	cause: string;
	hasActualSnippet: boolean;
}

function expectedLinesFromCause(cause: string): string[] | undefined {
	if (cause.startsWith("Failed to find expected lines")) {
		const lines = cause.split("\n").slice(1);
		while (lines.length > 0 && lines.at(-1) === "") lines.pop();
		return lines;
	}
	const contextMatch = /^Failed to find context '(.+)' in (.+)$/.exec(cause);
	if (contextMatch?.[1]) return [contextMatch[1]];
	return undefined;
}

function expectedContextPreview(cause: string): string | undefined {
	if (!cause.startsWith("Failed to find expected lines")) return undefined;
	return cause
		.split("\n")
		.slice(1)
		.find((line) => line.trim().length > 0)
		?.trim();
}

function hasUnifiedDiffHeader(cause: string, patchText: string): boolean {
	const contextMatch = /^Failed to find context '(.+)' in /.exec(cause);
	if (contextMatch?.[1] && UNIFIED_DIFF_CONTEXT.test(contextMatch[1].trim()))
		return true;
	return (
		(cause.includes("Failed to find context") ||
			cause.includes("Expected update hunk")) &&
		UNIFIED_DIFF_HEADER.test(patchText)
	);
}

function hasAddFileLineWithoutPlus(patchText: string): boolean {
	let inAddSection = false;
	for (const rawLine of patchText.split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (trimmed.startsWith("*** Add File: ")) {
			inAddSection = true;
			continue;
		}
		if (
			trimmed === "*** End Patch" ||
			trimmed.startsWith("*** Update File: ") ||
			trimmed.startsWith("*** Delete File: ")
		) {
			inAddSection = false;
			continue;
		}
		if (inAddSection && !rawLine.startsWith("+")) return true;
	}
	return false;
}

function extractTargetPathFromCause(cause: string): string | undefined {
	const expected = /^Failed to find expected lines in (.+?):/.exec(cause);
	if (expected?.[1]) return expected[1];
	const context = /^Failed to find context '.+' in (.+)$/.exec(cause);
	if (context?.[1]) return context[1];
	return undefined;
}

function tokensOf(line: string): string[] {
	return line.match(/[A-Za-z0-9_]+/g) ?? [];
}

function findBestAnchorStart(
	fileLines: readonly string[],
	expectedLines: readonly string[],
): number | undefined {
	const nonEmpty = expectedLines
		.slice(0, 12)
		.map((line, offset) => ({ trimmed: line.trim(), offset }))
		.filter((item) => item.trimmed.length > 0);
	if (nonEmpty.length === 0) return undefined;

	const distinctive = nonEmpty.reduce((best, item) =>
		item.trimmed.length > best.trimmed.length ? item : best,
	);
	let bestStart: number | undefined;
	let bestScore = 0;
	for (let i = 0; i < fileLines.length; i += 1) {
		if (fileLines[i]!.trim() !== distinctive.trimmed) continue;
		const candidateStart = Math.max(0, i - distinctive.offset);
		let score = 0;
		for (const item of nonEmpty) {
			if (fileLines[candidateStart + item.offset]?.trim() === item.trimmed)
				score += 1;
		}
		if (score > bestScore) {
			bestScore = score;
			bestStart = candidateStart;
		}
	}
	if (bestStart !== undefined) return bestStart;

	const anchorTokens = new Set(tokensOf(distinctive.trimmed));
	if (anchorTokens.size < 2) return undefined;
	let bestTokenHits = 0;
	for (let i = 0; i < fileLines.length; i += 1) {
		const lineTokens = new Set(tokensOf(fileLines[i]!));
		let hits = 0;
		for (const token of anchorTokens) {
			if (lineTokens.has(token)) hits += 1;
		}
		if (hits >= 2 && hits / anchorTokens.size >= 0.4 && hits > bestTokenHits) {
			bestTokenHits = hits;
			bestStart = Math.max(0, i - distinctive.offset);
		}
	}
	return bestStart;
}

function detectWhitespaceHint(
	windowLines: readonly string[],
	expectedLines: readonly string[],
): string | undefined {
	let sawIndentDiff = false;
	for (const expected of expectedLines) {
		const trimmed = expected.trim();
		if (!trimmed) continue;
		const actual = windowLines.find((line) => line.trim() === trimmed);
		if (!actual) continue;
		const expectedIndent = /^[\t ]*/.exec(expected)?.[0] ?? "";
		const actualIndent = /^[\t ]*/.exec(actual)?.[0] ?? "";
		if (expectedIndent === actualIndent) continue;
		if (actualIndent.includes("\t") && !expectedIndent.includes("\t"))
			return "Whitespace mismatch: file uses tabs; patch used spaces.";
		if (!actualIndent.includes("\t") && expectedIndent.includes("\t"))
			return "Whitespace mismatch: file uses spaces; patch used tabs.";
		sawIndentDiff = true;
	}
	return sawIndentDiff
		? "Indentation mismatch: leading whitespace differs from file."
		: undefined;
}

async function readNearbyFileSnippet(
	cwd: string,
	patchPath: string,
	expectedLines: readonly string[],
): Promise<string | undefined> {
	try {
		const resolved = resolvePatchPath({ cwd, patchPath });
		const info = await stat(resolved);
		if (!info.isFile() || info.size > MAX_DIAGNOSTIC_FILE_BYTES)
			return undefined;
		const content = await readFile(resolved, "utf8");
		const fileLines = content.split(/\r?\n/);
		if (fileLines.length > 1 && fileLines.at(-1) === "") fileLines.pop();
		const bestStart = findBestAnchorStart(fileLines, expectedLines);
		if (bestStart === undefined) return undefined;
		const start = Math.max(0, bestStart - 1);
		const desiredSpan = Math.min(
			MAX_SNIPPET_LINES,
			Math.max(expectedLines.length + 2, 6),
		);
		const end = Math.min(fileLines.length, start + desiredSpan);
		const windowLines = fileLines.slice(start, end);
		const formatted = windowLines.map((line, offset) => {
			const clipped =
				line.length > MAX_SNIPPET_LINE_CHARS
					? `${line.slice(0, MAX_SNIPPET_LINE_CHARS)}…`
					: line;
			return `${start + offset + 1}: ${clipped}`;
		});
		const whitespaceHint = detectWhitespaceHint(windowLines, expectedLines);
		return [
			`Actual lines ${start + 1}–${end}:`,
			...formatted,
			...(whitespaceHint ? [whitespaceHint] : []),
		].join("\n");
	} catch {
		return undefined;
	}
}

export async function diagnosePatchCause(options: {
	cwd: string;
	patchText: string;
	cause: string;
	failedPaths: readonly string[];
}): Promise<PatchCauseDiagnosis> {
	const { cwd, patchText, cause, failedPaths } = options;
	const preview = expectedContextPreview(cause);
	let summary =
		preview === undefined
			? cause
			: preview
				? `${cause.split("\n", 1)[0]}\nExpected near: ${preview}`
				: cause.split("\n", 1)[0]!;

	if (hasUnifiedDiffHeader(cause, patchText)) {
		return {
			cause: `${summary}\nHint: apply_patch does not use unified-diff line numbers; use @@ or @@ <exact code line>.`,
			hasActualSnippet: false,
		};
	}
	if (
		cause.includes("is not a valid hunk header") &&
		hasAddFileLineWithoutPlus(patchText)
	) {
		return {
			cause: `${summary}\nHint: every content line in *** Add File must start with '+'.`,
			hasActualSnippet: false,
		};
	}

	const expectedLines = expectedLinesFromCause(cause);
	const targetPath = failedPaths[0] ?? extractTargetPathFromCause(cause);
	if (!expectedLines?.length || !targetPath) {
		return { cause: summary, hasActualSnippet: false };
	}
	const snippet = await readNearbyFileSnippet(cwd, targetPath, expectedLines);
	if (!snippet) return { cause: summary, hasActualSnippet: false };
	summary = `${summary}\n${snippet}`;
	return { cause: summary, hasActualSnippet: true };
}

export function buildPartialFailureMessage(
	result: ExecutePatchResult,
	failedTargetSummary: string,
	cause: string,
): string {
	const lines = [
		failedTargetSummary
			? `apply_patch partially failed while patching ${failedTargetSummary}`
			: "apply_patch partially failed",
	];
	if (result.changedFiles.length > 0) {
		lines.push(`Changed paths: ${result.changedFiles.join(", ")}`);
	}
	lines.push(
		result.fuzz > 0
			? "Change details may be incomplete. Inspect affected paths before retrying unfinished edits."
			: failedTargetSummary
				? "Later sections did not run. MUST inspect the failed target before retrying unfinished edits."
				: "Later sections did not run. Inspect the failed target before retrying unfinished edits.",
		cause,
	);
	return lines.join("\n");
}

export function addContextRecovery(
	message: string,
	cause: string,
	failedTargets: readonly string[],
	hasActualSnippet: boolean,
): string {
	if (expectedContextPreview(cause) === undefined) return message;
	const target = failedTargets.join(", ") || "the failed file";
	return hasActualSnippet
		? `${message}\nRecovery: retry the failed edit against actual file lines (or read ${target} if more context is needed)`
		: `${message}\nRecovery: MUST read ${target} and retry only the failed edit against current contents`;
}
