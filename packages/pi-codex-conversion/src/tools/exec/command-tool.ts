import type {
	ExtensionAPI,
	KeybindingHints,
} from "@earendil-works/pi-coding-agent";
import { truncateToVisualLines } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Container,
	Text,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import { getPiConfiguredShellPath } from "../../adapter/prompt/runtime-shell.ts";
import {
	renderExecCommandCall,
	renderExecOutcome,
	renderGroupedExecCommandCall,
} from "../../ui/tool-rendering/exec-rendering.ts";
import { getExperimentalToolSampling } from "../tool-sampling.ts";
import { getExecOutcome, type ExecCommandTracker } from "./command-state.ts";
import { formatUnifiedExecResult } from "./format.ts";
import { renderTerminalOutput, sliceTailLines } from "./output.ts";
import type {
	ExecCommandInput,
	ExecSessionManager,
	UnifiedExecResult,
} from "./session-manager.ts";
import { MAX_EXEC_YIELD_TIME_MS } from "./shell.ts";

const EXEC_COMMAND_PARAMETERS = obj(
	{
		cmd: str({ description: "Shell command; do not quote the entire command" }),
		workdir: opt(str({ description: "Cwd" })),
		shell: opt(str()),
		tty: opt(
			bool({ description: "Keep stdin open for input or interruption" }),
		),
		yield_time_ms: opt(num({ description: "Wait ms" })),
		max_output_tokens: opt(num({ description: "Truncate" })),
		login: opt(bool()),
	},
	{ open: true },
);

interface ExecCommandParams {
	cmd: string;
	workdir?: string | undefined;
	shell?: string | undefined;
	tty?: boolean | undefined;
	yield_time_ms?: number | undefined;
	max_output_tokens?: number | undefined;
	login?: boolean | undefined;
}

interface ExecCommandToolOptions {
	compact?: boolean;
	customRendering?: boolean | undefined;
	promptSnippet?: boolean | undefined;
	showOutputWhenCollapsed?: boolean | undefined;
}

interface ExecCommandRenderContextLike extends Partial<KeybindingHints> {
	toolCallId?: string | undefined;
	expanded?: boolean | undefined;
	args?: { cmd?: unknown } | undefined;
	invalidate?: () => void | undefined;
	lastComponent?: Component | undefined;
}

function prepareExecCommandArguments(args: unknown): ExecCommandParams {
	if (!args || typeof args !== "object") return args as ExecCommandParams;
	const prepared = { ...(args as Record<string, unknown>) };
	if (!("cmd" in prepared) && "command" in prepared)
		prepared["cmd"] = prepared["command"]!;
	if (!("workdir" in prepared)) {
		if ("cwd" in prepared) prepared["workdir"] = prepared["cwd"]!;
		else if ("working_directory" in prepared)
			prepared["workdir"] = prepared["working_directory"]!;
	}
	return prepared as unknown as ExecCommandParams;
}

function parseExecCommandParams(params: unknown): ExecCommandParams {
	if (!params || typeof params !== "object")
		throw new Error("exec_command requires an object parameter");
	const cmd = "cmd" in params ? params.cmd : undefined;
	if (typeof cmd !== "string")
		throw new Error("exec_command requires a string 'cmd' parameter");
	return {
		cmd,
		workdir:
			"workdir" in params && typeof params.workdir === "string"
				? params.workdir
				: undefined,
		shell:
			"shell" in params && typeof params.shell === "string"
				? params.shell
				: undefined,
		tty:
			"tty" in params && typeof params.tty === "boolean"
				? params.tty
				: undefined,
		yield_time_ms:
			"yield_time_ms" in params && typeof params.yield_time_ms === "number"
				? params.yield_time_ms
				: undefined,
		max_output_tokens:
			"max_output_tokens" in params &&
			typeof params.max_output_tokens === "number"
				? params.max_output_tokens
				: undefined,
		login:
			"login" in params && typeof params.login === "boolean"
				? params.login
				: undefined,
	};
}

function isUnifiedExecResult(details: unknown): details is UnifiedExecResult {
	return (
		typeof details === "object" &&
		details !== null &&
		typeof (details as { output?: unknown }).output === "string"
	);
}

const COLLAPSED_OUTPUT_MAX_VISUAL_LINES = 4;
const COLLAPSED_OUTPUT_MAX_CHARS = 16_000;
const COLLAPSED_OUTPUT_MAX_LINES = 160;
type CollapsedExecOutput = Pick<UnifiedExecResult, "output"> &
	Partial<Pick<UnifiedExecResult, "session_id" | "wall_time_seconds">>;

function sliceTailCharsAtLineBoundary(
	text: string,
	maxChars: number,
): { text: string; truncated: boolean } {
	if (text.length <= maxChars) return { text, truncated: false };
	let start = text.length - maxChars;
	const code = text.charCodeAt(start);
	if (code >= 0xdc00 && code <= 0xdfff) start += 1;
	let sliced = text.slice(start);
	const newline = sliced.indexOf("\n");
	if (newline !== -1) sliced = sliced.slice(newline + 1);
	return { text: sliced, truncated: true };
}

function collapsedOutput(
	result: CollapsedExecOutput,
	theme: { fg(role: string, text: string): string },
): { text: string; truncated: boolean } {
	const chars = sliceTailCharsAtLineBoundary(
		renderTerminalOutput(result.output).trimEnd(),
		COLLAPSED_OUTPUT_MAX_CHARS,
	);
	const lines = sliceTailLines(chars.text, COLLAPSED_OUTPUT_MAX_LINES);
	const truncated = chars.truncated || lines.truncated;
	const parts = [lines.text];
	if (result.session_id !== undefined)
		parts.push(
			theme.fg("accent", `Session ${result.session_id} still running`),
		);
	if (typeof result.wall_time_seconds === "number" && parts.some(Boolean))
		parts.push(
			theme.fg("muted", `Took ${result.wall_time_seconds.toFixed(1)}s`),
		);
	return { text: parts.filter(Boolean).join("\n"), truncated };
}

class CollapsedExecOutputComponent implements Component {
	private result: CollapsedExecOutput;
	private theme: { fg(role: string, text: string): string };
	private context: ExecCommandRenderContextLike | undefined;
	private cached: { width: number; lines: string[] } | undefined;

	constructor(
		result: CollapsedExecOutput,
		theme: { fg(role: string, text: string): string },
		context: ExecCommandRenderContextLike | undefined,
	) {
		this.result = result;
		this.theme = theme;
		this.context = context;
	}

	update(
		result: CollapsedExecOutput,
		theme: { fg(role: string, text: string): string },
		context: ExecCommandRenderContextLike | undefined,
	): void {
		const same =
			this.theme === theme &&
			this.result.output === result.output &&
			this.result.session_id === result.session_id &&
			this.result.wall_time_seconds === result.wall_time_seconds;
		this.result = result;
		this.theme = theme;
		this.context = context;
		if (!same) this.cached = undefined;
	}

	render(width: number): string[] {
		if (this.cached && this.cached.width === width) return this.cached.lines;
		const output = collapsedOutput(this.result, this.theme);
		const preview = output.text
			? truncateToVisualLines(
					this.theme.fg("dim", output.text),
					COLLAPSED_OUTPUT_MAX_VISUAL_LINES,
					width,
					4,
				)
			: { visualLines: [], skippedCount: 0 };
		let lines: string[];
		if (!output.truncated && preview.skippedCount <= 0) {
			lines = [...preview.visualLines];
		} else {
			const hint = output.truncated
				? "... (earlier output hidden,"
				: `... (${preview.skippedCount} earlier lines,`;
			lines = [
				truncateToWidth(
					`    ${this.theme.fg("muted", hint)} ${this.context?.keyHint?.("app.tools.expand", "to expand") ?? "expand tool details"}${this.theme.fg("muted", ")")}`,
					width,
					"...",
				),
				...preview.visualLines,
			];
		}
		this.cached = { width, lines };
		return lines;
	}

	invalidate(): void {
		this.cached = undefined;
	}
}

class CollapsedExecResultContainer extends Container {
	outcomeText?: Text | undefined;
	collapsedOutput?: CollapsedExecOutputComponent | undefined;
}

class ExpandedExecResultText extends Text {
	private cachedOutput?: string | undefined;
	private cachedSessionId?: number | undefined;
	private cachedExitCode?: number | undefined;
	private cachedTheme?: { fg(role: string, text: string): string } | undefined;

	constructor() {
		super("", 4, 0);
	}

	override invalidate(): void {
		super.invalidate();
		this.cachedTheme = undefined;
	}

	update(
		rawOutput: string,
		sessionId: number | undefined,
		exitCode: number | undefined,
		theme: { fg(role: string, text: string): string },
	): void {
		if (
			this.cachedTheme === theme &&
			this.cachedOutput === rawOutput &&
			this.cachedSessionId === sessionId &&
			this.cachedExitCode === exitCode
		) {
			return;
		}
		this.cachedOutput = rawOutput;
		this.cachedSessionId = sessionId;
		this.cachedExitCode = exitCode;
		this.cachedTheme = theme;
		let text = theme.fg(
			"dim",
			renderTerminalOutput(rawOutput) || "(no output)",
		);
		if (sessionId !== undefined)
			text += `\n${theme.fg("accent", `Session ${sessionId} still running`)}`;
		if (exitCode !== undefined)
			text += `\n${theme.fg("muted", `Exit code: ${exitCode}`)}`;
		this.setText(text);
	}
}

function renderCollapsedOutput(
	result: CollapsedExecOutput,
	theme: { fg(role: string, text: string): string },
	context: ExecCommandRenderContextLike | undefined,
): CollapsedExecOutputComponent {
	return new CollapsedExecOutputComponent(result, theme, context);
}

function renderCall(
	args: { cmd?: unknown },
	theme: { fg(role: string, text: string): string; bold(text: string): string },
	context: ExecCommandRenderContextLike | undefined,
	tracker: ExecCommandTracker,
) {
	const command = typeof args.cmd === "string" ? args.cmd : "";
	tracker.registerRenderContext(
		context?.toolCallId,
		context?.invalidate ?? (() => {}),
	);
	const info = tracker.getRenderInfo(context?.toolCallId, command);
	let text = "";
	if (!info.hidden) {
		const expanded = context?.expanded === true;
		text = info.exploration
			? renderGroupedExecCommandCall(
					info.exploration,
					info.status,
					theme,
					expanded,
				)
			: renderExecCommandCall(
					command,
					info.status,
					theme,
					expanded,
					info.outcome,
					info.summary,
				);
	}
	if (context?.lastComponent instanceof Text) {
		context.lastComponent.setText(text);
		return context.lastComponent;
	}
	return new Text(text, 0, 0);
}

function renderResult(
	result: {
		content: Array<{ type: string; text?: string | undefined }>;
		details?: unknown | undefined;
	},
	renderOptions: { expanded: boolean; isPartial: boolean },
	theme: { fg(role: string, text: string): string },
	context: ExecCommandRenderContextLike | undefined,
	tracker: ExecCommandTracker,
	options: ExecCommandToolOptions,
) {
	const command =
		typeof context?.args?.cmd === "string" ? context.args.cmd : "";
	const info = tracker.getRenderInfo(context?.toolCallId, command);
	if (info.hidden) return new Container();
	const details = isUnifiedExecResult(result.details)
		? result.details
		: undefined;
	const textContent = result.content.find((item) => item.type === "text");
	const plainText = textContent?.text ?? "";
	if (!renderOptions.expanded) {
		const container =
			context?.lastComponent instanceof CollapsedExecResultContainer
				? context.lastComponent
				: new CollapsedExecResultContainer();
		// Restored rows have result details but no live tracker entry.
		const outcome =
			!info.outcome && !renderOptions.isPartial && details
				? getExecOutcome(command, details)
				: undefined;
		if (outcome) {
			const renderedOutcome = renderExecOutcome(outcome, theme);
			if (container.outcomeText) container.outcomeText.setText(renderedOutcome);
			else container.outcomeText = new Text(renderedOutcome, 4, 0);
		} else {
			container.outcomeText = undefined;
		}
		const collapsed =
			details && renderOptions.isPartial
				? { output: details.output, session_id: details.session_id }
				: (details ?? (plainText ? { output: plainText } : undefined));
		if (options.showOutputWhenCollapsed && collapsed) {
			if (container.collapsedOutput)
				container.collapsedOutput.update(collapsed, theme, context);
			else
				container.collapsedOutput = renderCollapsedOutput(
					collapsed,
					theme,
					context,
				);
		} else {
			container.collapsedOutput = undefined;
		}
		const nextChildren: Component[] = [];
		if (container.outcomeText) nextChildren.push(container.outcomeText);
		if (container.collapsedOutput) nextChildren.push(container.collapsedOutput);
		const sameChildren =
			container.children.length === nextChildren.length &&
			container.children.every((child, index) => child === nextChildren[index]);
		if (!sameChildren) {
			container.clear();
			for (const child of nextChildren) container.addChild(child);
		}
		return container;
	}
	const expandedText =
		context?.lastComponent instanceof ExpandedExecResultText
			? context.lastComponent
			: new ExpandedExecResultText();
	expandedText.update(
		details?.output ?? plainText,
		details?.session_id,
		details?.exit_code,
		theme,
	);
	return expandedText;
}

export function createExecCommandTool(
	tracker: ExecCommandTracker,
	sessions: ExecSessionManager,
	options: ExecCommandToolOptions = {},
): Parameters<ExtensionAPI["registerTool"]>[0] {
	const constrainedSampling = getExperimentalToolSampling("exec_command");
	const tool: Parameters<ExtensionAPI["registerTool"]>[0] = {
		name: "exec_command",
		label: "exec_command",
		description: "Run shell commands",
		...(options.promptSnippet === false
			? {}
			: { promptSnippet: "Run command" }),
		parameters: EXEC_COMMAND_PARAMETERS,
		...(constrainedSampling ? { constrainedSampling } : {}),
		prepareArguments: prepareExecCommandArguments,
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			if (signal?.aborted) throw new Error("exec_command aborted");
			const parsedInput = parseExecCommandParams(params);
			const sessionId = ctx.sessionManager.getSessionId();
			const model = ctx.model;
			const input: ExecCommandInput = {
				...parsedInput,
				ownerSessionId: sessionId,
				env: {
					PI_SESSION_ID: sessionId || undefined,
					PI_SESSION_FILE: ctx.sessionManager.getSessionFile() || undefined,
					PI_PROVIDER: model?.provider,
					PI_MODEL: model?.id,
					PI_REASONING_LEVEL: ctx.thinkingLevel || undefined,
				},
				...(parsedInput.shell === undefined
					? { defaultShell: getPiConfiguredShellPath(ctx) }
					: {}),
			};
			const toToolResult = (partial: UnifiedExecResult) => ({
				content: [
					{
						type: "text" as const,
						text: formatUnifiedExecResult(partial, options.compact),
					},
				],
				details: partial,
			});
			const execInput = input.tty
				? input
				: { ...input, max_yield_time_ms: MAX_EXEC_YIELD_TIME_MS };
			const result = await sessions.exec(
				execInput,
				ctx.cwd,
				signal,
				onUpdate ? (partial) => onUpdate(toToolResult(partial)) : undefined,
			);
			if (result.session_id !== undefined)
				tracker.recordPersistentSession(toolCallId, result.session_id);
			else tracker.recordOutcome(toolCallId, getExecOutcome(input.cmd, result));
			return toToolResult(result);
		},
		...(options.customRendering === false
			? {}
			: {
					renderCall: ((
						args: { cmd?: unknown },
						theme: {
							fg(role: string, text: string): string;
							bold(text: string): string;
						},
						context?: ExecCommandRenderContextLike,
					) => renderCall(args, theme, context, tracker)) as never,
					renderResult: ((
						result: {
							content: Array<{ type: string; text?: string | undefined }>;
							details?: unknown;
						},
						renderOptions: { expanded: boolean; isPartial: boolean },
						theme: { fg(role: string, text: string): string },
						context?: ExecCommandRenderContextLike,
					) =>
						renderResult(
							result,
							renderOptions,
							theme,
							context,
							tracker,
							options,
						)) as never,
				}),
	};
	return tool;
}
