import { highlightCode } from "@earendil-works/pi-coding-agent";
import { type Component, Text, truncateToWidth } from "@earendil-works/pi-tui";
import {
	clickToExpand,
	localExpansion,
	locallyExpanded,
} from "./local-expansion.js";
import type { ToolDetailsMode } from "../../adapter/activation/config-contract.ts";
import { expandHint } from "./render-content.js";
import type { CodeModeRenderTracker } from "./render-tracker.js";
import type { CodeModeRenderContext, CodeModeRenderTheme } from "./types.js";

const callTexts = new WeakMap<Component, CodeCallText>();

class CodeCallText extends Text {
	private highlighted:
		| { code: string; theme: CodeModeRenderTheme; lines: string[] }
		| undefined;
	private previewHighlighted:
		| { code: string; theme: CodeModeRenderTheme; lines: string[] }
		| undefined;

	highlight(code: string, theme: CodeModeRenderTheme): string[] {
		if (this.highlighted?.code !== code || this.highlighted.theme !== theme)
			this.highlighted = {
				code,
				theme,
				lines: highlightCode(code, "javascript"),
			};
		return this.highlighted.lines;
	}

	highlightPreview(code: string, theme: CodeModeRenderTheme): string[] {
		if (
			this.previewHighlighted?.code !== code ||
			this.previewHighlighted.theme !== theme
		)
			this.previewHighlighted = {
				code,
				theme,
				lines: highlightCode(code, "javascript"),
			};
		return this.previewHighlighted.lines;
	}

	override invalidate(): void {
		this.highlighted = undefined;
		this.previewHighlighted = undefined;
		super.invalidate();
	}
}

export function renderExecCall(
	args: { code?: unknown },
	theme: CodeModeRenderTheme,
	context: CodeModeRenderContext | undefined,
	tracker: CodeModeRenderTracker,
	details: ToolDetailsMode = "preview",
): Component {
	tracker.register(context?.toolCallId, context?.invalidate);
	const code = typeof args.code === "string" ? args.code : "";
	if (!context?.expanded && details === "minimal") {
		if (!context?.executionStarted || !context.isPartial)
			return new Text("", 0, 0);
		const names = customToolNames(code);
		const suffix = names.length > 0 ? ` · ${names.join(" · ")}` : "";
		return new Text(
			`${theme.fg("dim", "•")} ${theme.bold(`Running code${suffix}`)}`,
			0,
			0,
		);
	}
	const view = localExpansion(context);
	const expanded = locallyExpanded(view, "script");
	const component =
		(context?.lastComponent && callTexts.get(context.lastComponent)) ??
		new CodeCallText("", 0, 0);
	const status = tracker.status(context?.toolCallId);
	const pending =
		context?.executionStarted === false && context.isPartial !== false;
	const running =
		status === "running" ||
		(status === undefined && context?.executionStarted && context.isPartial);
	const verb = pending
		? "Pending"
		: running
			? "Running"
			: status === "yielded"
				? "Started"
				: "Ran";
	const trimmed = code.trim();
	let text = `${theme.fg("dim", "•")} ${theme.bold(`${verb} code`)}`;
	if (!expanded && details === "preview" && trimmed) {
		const { head, skippedCount } = extractPreviewCode(trimmed, 3);
		text += `\n${previewCode(component.highlightPreview(head, theme), skippedCount, theme, context)}`;
	}
	const names = customToolNames(code);
	if (names.length > 0)
		text += `\n${theme.fg("dim", "  └ ")}${theme.fg("accent", names.join(" · "))}`;
	if (expanded && trimmed)
		text += `\n\n${component.highlight(code, theme).join("\n")}`;
	component.setText(text);
	const wrapper = clickToExpand(component, view, "script");
	callTexts.set(wrapper, component);
	return wrapper;
}

export function renderWaitCall(
	args: { cell_id?: unknown; terminate?: unknown },
	theme: CodeModeRenderTheme,
	context: CodeModeRenderContext | undefined,
	tracker: CodeModeRenderTracker,
	details: ToolDetailsMode = "preview",
): Text {
	tracker.register(context?.toolCallId, context?.invalidate);
	if (!context?.expanded && details === "minimal") return new Text("", 0, 0);
	const status = tracker.status(context?.toolCallId);
	const pending =
		context?.executionStarted === false && context.isPartial !== false;
	const done =
		status !== "running" &&
		!(status === undefined && context?.executionStarted && context.isPartial);
	const terminate = args.terminate === true;
	const title = pending
		? "Pending code cell request"
		: terminate
			? done
				? "Terminated code cell"
				: "Terminating code cell"
			: done
				? "Waited for code cell"
				: "Waiting for code cell";
	const cell = typeof args.cell_id === "string" ? ` #${args.cell_id}` : "";
	return new Text(
		`${theme.fg("dim", "•")} ${theme.bold(title)}${theme.fg("muted", cell)}`,
		0,
		0,
	);
}

function customToolNames(code: string): string[] {
	const names: string[] = [];
	const seen = new Set<string>();
	for (const match of code.matchAll(
		/\btools\.([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g,
	)) {
		const name = match[1]!;
		if (seen.has(name)) continue;
		seen.add(name);
		names.push(name);
	}
	return names;
}

function extractPreviewCode(
	trimmed: string,
	maxLines: number,
): { head: string; skippedCount: number } {
	let pos = 0;
	let linesFound = 0;
	while (linesFound < maxLines) {
		const nl = trimmed.indexOf("\n", pos);
		if (nl === -1) return { head: trimmed, skippedCount: 0 };
		linesFound += 1;
		pos = nl + 1;
	}
	const head = trimmed.slice(0, pos - 1);
	let skippedCount = 1;
	for (
		let nl = trimmed.indexOf("\n", pos);
		nl !== -1;
		nl = trimmed.indexOf("\n", nl + 1)
	) {
		skippedCount += 1;
	}
	return { head, skippedCount };
}

function previewCode(
	highlighted: string[],
	skippedCount: number,
	theme: CodeModeRenderTheme,
	context: CodeModeRenderContext | undefined,
): string {
	// Truncation resets must preserve the surrounding tool panel background.
	const lines = highlighted
		.slice(0, 3)
		.map((line) =>
			truncateToWidth(`  ${line}`, 100, "...").replaceAll(
				"\x1b[0m",
				"\x1b[39m",
			),
		);
	const totalSkipped = skippedCount + (highlighted.length - lines.length);
	if (totalSkipped > 0)
		lines.push(
			theme.fg(
				"muted",
				`  ... (${totalSkipped} more lines, ${expandHint(context)})`,
			),
		);
	return lines.join("\n");
}
