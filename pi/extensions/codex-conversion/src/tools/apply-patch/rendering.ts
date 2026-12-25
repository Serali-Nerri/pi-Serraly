import {
	buildFilePreviews,
	buildFileSummaries,
	type FilePreview,
	type PreviewLine,
} from "./patch-preview.ts";
import { isAbsolute, relative, resolve } from "node:path";
import { renderDiff } from "@earendil-works/pi-coding-agent";
import { parsePatchActions } from "../../patch/parser.ts";
import type { ParsedPatchAction } from "../../patch/types.ts";

function previewActions(patchText: string): ParsedPatchAction[] {
	try {
		return parsePatchActions({ text: patchText });
	} catch {
		return [];
	}
}

export function capturePatchPreviews(
	patchText: string,
	cwd = process.cwd(),
	parsedActions?: readonly ParsedPatchAction[],
): FilePreview[] {
	return buildFilePreviews(parsedActions ?? previewActions(patchText), cwd);
}

export function formatApplyPatchSummary(
	patchText: string,
	cwd = process.cwd(),
	parsedActions?: readonly ParsedPatchAction[] | undefined,
	previews?: readonly FilePreview[],
): string {
	const files =
		previews ??
		buildFileSummaries(parsedActions ?? previewActions(patchText), cwd);
	if (files.length === 0) {
		return "";
	}

	const totalAdded = files.reduce((sum, file) => sum + file.added, 0);
	const totalRemoved = files.reduce((sum, file) => sum + file.removed, 0);
	const lines: string[] = [];

	if (files.length === 1) {
		const file = files[0]!;
		lines.push(
			`${bulletHeader(file.verb, formatPatchTarget(file.path, file.movePath, cwd))} ${renderCounts(file.added, file.removed)}`,
		);
		return lines.join("\n");
	}

	lines.push(
		`${bulletHeader("Edited", `${files.length} files`)} ${renderCounts(totalAdded, totalRemoved)}`,
	);
	for (const [index, file] of files.entries()) {
		const prefix = index === 0 ? "  └ " : "    ";
		lines.push(
			`${prefix}${formatPatchTarget(file.path, file.movePath, cwd)} ${renderCounts(file.added, file.removed)}`,
		);
	}

	return lines.join("\n");
}

export function collapseApplyPatchDiff(
	full: string,
	maxPreviewLines: number,
	expandHint: string,
): string {
	const fullLines = full.split("\n");
	const visibleLines = fullLines.slice(0, maxPreviewLines + 1);
	const remaining = fullLines.length - visibleLines.length;
	const lines = [...visibleLines];
	if (remaining > 0) {
		lines.push(`    ... (${remaining} more lines, ${expandHint})`);
	}
	return lines.join("\n");
}

export function renderCollapsedApplyPatchCall(
	patchText: string,
	maxPreviewLines: number,
	expandHint: string,
	cwd = process.cwd(),
	files: readonly FilePreview[] = capturePatchPreviews(patchText, cwd),
): string {
	if (files.length === 0) {
		return "";
	}

	const maxVisible = Math.max(0, maxPreviewLines + 1);
	const totalAdded = files.reduce((sum, file) => sum + file.added, 0);
	const totalRemoved = files.reduce((sum, file) => sum + file.removed, 0);
	const lines: string[] = [];
	let totalLines = 0;

	if (files.length === 1) {
		const file = files[0]!;
		totalLines = 1 + file.lines.length;
		if (lines.length < maxVisible) {
			lines.push(
				`${bulletHeader(file.verb, formatPatchTarget(file.path, file.movePath, cwd))} ${renderCounts(file.added, file.removed)}`,
			);
		}
		const budget = maxVisible - lines.length;
		if (budget > 0 && file.lines.length > 0) {
			lines.push(...renderCappedPreviewLines(file.lines, budget));
		}
	} else {
		totalLines = 1;
		if (lines.length < maxVisible) {
			lines.push(
				`${bulletHeader("Edited", `${files.length} files`)} ${renderCounts(totalAdded, totalRemoved)}`,
			);
		}
		for (const [index, file] of files.entries()) {
			if (index > 0) {
				totalLines += 1;
				if (lines.length < maxVisible) {
					lines.push("");
				}
			}
			totalLines += 1;
			if (lines.length < maxVisible) {
				lines.push(
					`  └ ${formatPatchTarget(file.path, file.movePath, cwd)} ${renderCounts(file.added, file.removed)}`,
				);
			}
			totalLines += file.lines.length;
			const budget = maxVisible - lines.length;
			if (budget > 0 && file.lines.length > 0) {
				lines.push(...renderCappedPreviewLines(file.lines, budget));
			}
		}
	}

	const remaining = totalLines - lines.length;
	if (remaining > 0) {
		lines.push(`    ... (${remaining} more lines, ${expandHint})`);
	}
	return lines.join("\n");
}

export function renderApplyPatchCall(
	patchText: string,
	cwd = process.cwd(),
	files: readonly FilePreview[] = capturePatchPreviews(patchText, cwd),
): string {
	if (files.length === 0) {
		return "";
	}

	const totalAdded = files.reduce((sum, file) => sum + file.added, 0);
	const totalRemoved = files.reduce((sum, file) => sum + file.removed, 0);
	const lines: string[] = [];

	if (files.length === 1) {
		const file = files[0]!;
		lines.push(
			`${bulletHeader(file.verb, formatPatchTarget(file.path, file.movePath, cwd))} ${renderCounts(file.added, file.removed)}`,
		);
		lines.push(...renderPreviewLines(file.lines));
		return lines.join("\n");
	}

	lines.push(
		`${bulletHeader("Edited", `${files.length} files`)} ${renderCounts(totalAdded, totalRemoved)}`,
	);
	for (const [index, file] of files.entries()) {
		if (index > 0) {
			lines.push("");
		}
		lines.push(
			`  └ ${formatPatchTarget(file.path, file.movePath, cwd)} ${renderCounts(file.added, file.removed)}`,
		);
		lines.push(...renderPreviewLines(file.lines));
	}

	return lines.join("\n");
}

function maxLineNumberWidth(lines: readonly PreviewLine[]): number {
	let maxLineNumber = 1;
	for (let index = 0; index < lines.length; index += 1) {
		const lineNumber = lines[index]!.lineNumber;
		if (lineNumber > maxLineNumber) {
			maxLineNumber = lineNumber;
		}
	}
	return String(maxLineNumber).length;
}

function formatPreviewLine(line: PreviewLine, numberWidth: number): string {
	return `    ${String(line.lineNumber).padStart(numberWidth, " ")} ${line.marker}${line.text}`;
}

function renderCappedPreviewLines(
	lines: readonly PreviewLine[],
	maxLines: number,
): string[] {
	const numberWidth = maxLineNumberWidth(lines);
	// Include up to two lookahead lines so renderDiff preserves intra-line diff
	// pairing at the slice boundary without rendering the entire file.
	const slice =
		lines.length <= maxLines + 2 ? lines : lines.slice(0, maxLines + 2);
	const rendered = renderPreviewLines(slice, numberWidth);
	return rendered.length <= maxLines ? rendered : rendered.slice(0, maxLines);
}

function renderPreviewLines(
	lines: readonly PreviewLine[],
	numberWidth = maxLineNumberWidth(lines),
): string[] {
	if (lines.length === 0) {
		return [];
	}

	const diffText = lines
		.map(
			(line) =>
				`${line.marker}${String(line.lineNumber).padStart(numberWidth, " ")} ${line.text}`,
		)
		.join("\n");
	try {
		return renderDiff(diffText)
			.split("\n")
			.map((line) => `    ${line}`);
	} catch {
		return lines.map((line) => formatPreviewLine(line, numberWidth));
	}
}

export function formatPatchTarget(
	path: string,
	movePath: string | undefined,
	cwd: string,
): string {
	const from = displayPath(path, cwd);
	if (!movePath || resolve(cwd, path) === resolve(cwd, movePath)) {
		return from;
	}
	return `${from} → ${displayPath(movePath, cwd)}`;
}

function displayPath(path: string, cwd: string): string {
	if (!isAbsolute(path)) {
		return path;
	}

	const relativePath = relative(cwd, path);
	if (
		relativePath !== "" &&
		!relativePath.startsWith("..") &&
		!isAbsolute(relativePath)
	) {
		return relativePath;
	}

	return path;
}

function bulletHeader(verb: string, label: string): string {
	return `• ${verb} ${label}`;
}

function renderCounts(added: number, removed: number): string {
	return `(+${added} -${removed})`;
}
