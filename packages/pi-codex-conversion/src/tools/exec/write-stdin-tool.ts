import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import { type Component, Container, Text } from "@earendil-works/pi-tui";
import {
	renderExecOutcome,
	renderWriteStdinCall,
} from "../../ui/tool-rendering/exec-rendering.ts";
import type {
	ExecSessionManager,
	UnifiedExecResult,
} from "./session-manager.ts";
import { formatUnifiedExecResult } from "./format.ts";
import { renderTerminalOutput, sliceTailLines } from "./output.ts";

const WRITE_STDIN_PARAMETERS = obj(
	{
		session_id: num(),
		chars: opt(
			str({
				description:
					"Nonempty input requires tty=true on exec_command. Omit to read output.",
			}),
		),
		yield_time_ms: opt(num({ description: "Wait ms" })),
		max_output_tokens: opt(num({ description: "Truncate" })),
		terminate: opt(
			bool({ description: "Stop a process you started; omit other options" }),
		),
	},
	{ open: true },
);

interface WriteStdinParams {
	session_id: number;
	chars?: string | undefined;
	yield_time_ms?: number | undefined;
	max_output_tokens?: number | undefined;
	terminate?: boolean | undefined;
}

interface FormattedExecTranscript {
	output: string;
	sessionId?: number | undefined;
	exitCode?: number | undefined;
}

function parseFormattedExecTranscript(text: string): FormattedExecTranscript {
	const marker = "\nOutput:\n";
	const markerIndex = text.indexOf(marker);
	const output =
		markerIndex !== -1 ? text.slice(markerIndex + marker.length) : text;
	const metadata = markerIndex !== -1 ? text.slice(0, markerIndex) : text;
	const sessionMatch =
		metadata.match(/^Session (\d+) running\./m) ??
		metadata.match(
			/(?:Process running with session ID|Call write_stdin\(\{ session_id:) (\d+)(?: \}\))?/,
		);
	const exitCodeMatch =
		markerIndex === -1
			? null
			: metadata.match(
					/^(?:Process exited with code |Exit code: )(-?\d+)(?=\n|$)/,
				);
	return {
		output:
			markerIndex === -1 &&
			/^Session \d+ running\. Exit (?:auto-reported|is reported automatically)/.test(
				text,
			)
				? ""
				: output,
		sessionId: sessionMatch ? Number(sessionMatch[1]!) : undefined,
		exitCode: exitCodeMatch ? Number(exitCodeMatch[1]!) : undefined,
	};
}

function getResultState(result: {
	details?: unknown | undefined;
	content: Array<{ type: string; text?: string | undefined }>;
}): FormattedExecTranscript {
	const details = isUnifiedExecResult(result.details)
		? result.details
		: undefined;
	const content = result.content.find((item) => item.type === "text");
	if (details) {
		return {
			output: details.output,
			sessionId: details.session_id,
			exitCode: details.exit_code,
		};
	}
	if (content?.type === "text") {
		return parseFormattedExecTranscript(content.text ?? "");
	}
	return { output: "" };
}

function parseWriteStdinParams(params: unknown): WriteStdinParams {
	if (
		!params ||
		typeof params !== "object" ||
		!("session_id" in params) ||
		typeof params.session_id !== "number"
	) {
		throw new Error("write_stdin requires numeric 'session_id'");
	}
	const terminate = "terminate" in params && params.terminate === true;
	if (
		terminate &&
		Object.keys(params).some(
			(key) => key !== "session_id" && key !== "terminate",
		)
	)
		throw new Error(
			"Pass only session_id and terminate: true to stop a process",
		);
	const chars =
		"chars" in params && typeof params.chars === "string"
			? params.chars
			: undefined;
	const yield_time_ms =
		"yield_time_ms" in params && typeof params.yield_time_ms === "number"
			? params.yield_time_ms
			: undefined;
	const max_output_tokens =
		"max_output_tokens" in params &&
		typeof params.max_output_tokens === "number"
			? params.max_output_tokens
			: undefined;
	return {
		session_id: params.session_id,
		chars,
		yield_time_ms,
		max_output_tokens,
		terminate,
	};
}

function isUnifiedExecResult(details: unknown): details is UnifiedExecResult {
	return (
		typeof details === "object" &&
		details !== null &&
		typeof (details as { output?: unknown }).output === "string"
	);
}

const WRITE_STDIN_COLLAPSED_MAX_CHARS = 8_000;
const WRITE_STDIN_COLLAPSED_PRE_SLICE_CHARS =
	WRITE_STDIN_COLLAPSED_MAX_CHARS * 2;
const WRITE_STDIN_COLLAPSED_MAX_LINES = 5;

class WriteStdinText extends Text {
	readonly padX: number;
	constructor(text: string, padX: number) {
		super(text, padX, 0);
		this.padX = padX;
	}
}

function reuseWriteStdinText(
	lastComponent: Component | undefined,
	text: string,
	padX: number,
): Text {
	if (lastComponent instanceof WriteStdinText && lastComponent.padX === padX) {
		lastComponent.setText(text);
		return lastComponent;
	}
	return new WriteStdinText(text, padX);
}

function sliceWriteStdinCollapsedTail(rawOutput: string): string {
	let tail = renderTerminalOutput(rawOutput).trimEnd();
	if (tail.length > WRITE_STDIN_COLLAPSED_PRE_SLICE_CHARS) {
		tail = tail.slice(-WRITE_STDIN_COLLAPSED_PRE_SLICE_CHARS);
		const newline = tail.indexOf("\n");
		if (newline !== -1) tail = tail.slice(newline + 1);
	}
	tail = sliceTailLines(tail, WRITE_STDIN_COLLAPSED_MAX_LINES).text;
	if (tail.length <= WRITE_STDIN_COLLAPSED_MAX_CHARS) return tail;
	let start = tail.length - WRITE_STDIN_COLLAPSED_MAX_CHARS;
	const code = tail.charCodeAt(start);
	if (code >= 0xdc00 && code <= 0xdfff) start += 1;
	return tail.slice(start);
}

function createEmptyResultComponent(): Container {
	return new Container();
}

export function createWriteStdinTool(
	sessions: ExecSessionManager,
	options: {
		compact?: boolean;
		promptSnippet?: boolean | undefined;
		showOutputWhenCollapsed?: boolean | undefined;
	} = {},
): Parameters<ExtensionAPI["registerTool"]>[0] {
	const tool: Parameters<ExtensionAPI["registerTool"]>[0] = {
		name: "write_stdin",
		label: "write_stdin",
		description: "Send input, read output or stop a shell process",
		...(options.promptSnippet === false
			? {}
			: { promptSnippet: "Control a shell process" }),
		parameters: WRITE_STDIN_PARAMETERS,
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			let result: UnifiedExecResult;
			try {
				const typed = parseWriteStdinParams(params);
				if (typed.terminate) {
					if (signal?.aborted) throw new Error("Aborted before termination");
					const status = await sessions.terminateOwnedSession(
						typed.session_id,
						ctx.sessionManager.getSessionId(),
					);
					const text =
						status === "requested"
							? `Termination requested for process session ${typed.session_id}. Exit is reported automatically.`
							: `Process session ${typed.session_id} already exited.`;
					return {
						content: [{ type: "text", text }],
						details: { termination: status },
					};
				}
				const toToolResult = (partial: UnifiedExecResult) => ({
					content: [
						{
							type: "text" as const,
							text: formatUnifiedExecResult(partial, options.compact),
						},
					],
					details: partial,
				});
				result = await sessions.write(
					typed,
					signal,
					onUpdate ? (partial) => onUpdate(toToolResult(partial)) : undefined,
				);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				throw new Error(`write_stdin failed: ${message}`);
			}
			return {
				content: [
					{
						type: "text",
						text: formatUnifiedExecResult(result, options.compact),
					},
				],
				details: result,
			};
		},
		renderCall(args, theme, context) {
			const inputArgs = args as Partial<WriteStdinParams>;
			const sessionId =
				typeof inputArgs.session_id === "number" ? inputArgs.session_id : "?";
			let text: string;
			if (inputArgs.terminate === true) {
				text = theme.bold(`Stop background shell #${sessionId}`);
			} else {
				const input =
					typeof inputArgs.chars === "string" ? inputArgs.chars : undefined;
				const command =
					typeof sessionId === "number"
						? sessions.getSessionCommand(sessionId)
						: undefined;
				text = renderWriteStdinCall(sessionId, input, command, theme);
			}
			return reuseWriteStdinText(context?.lastComponent, text, 0);
		},
		renderResult(result, { expanded, isPartial }, theme, context) {
			if (
				result.details &&
				typeof result.details === "object" &&
				"termination" in result.details
			) {
				const content = result.content.find((item) => item.type === "text");
				return reuseWriteStdinText(
					context?.lastComponent,
					theme.fg("muted", content?.text ?? ""),
					4,
				);
			}
			const state = getResultState(result);
			if (!expanded) {
				if (!isPartial) {
					const exitCode = state.exitCode;
					return typeof exitCode === "number" && exitCode !== 0
						? reuseWriteStdinText(
								context?.lastComponent,
								renderExecOutcome({ kind: "nonzero", exitCode }, theme),
								4,
							)
						: createEmptyResultComponent();
				}
				if (!options.showOutputWhenCollapsed)
					return createEmptyResultComponent();
				const tail = sliceWriteStdinCollapsedTail(state.output);
				const status =
					state.sessionId === undefined
						? ""
						: `Session ${state.sessionId} still running`;
				return reuseWriteStdinText(
					context?.lastComponent,
					theme.fg(
						"dim",
						[tail, status].filter(Boolean).join("\n") || "Waiting for output",
					),
					0,
				);
			}
			const output = renderTerminalOutput(state.output);
			let text = theme.fg("dim", output || "(no output)");
			if (state.sessionId !== undefined) {
				text += `\n${theme.fg("accent", `Session ${state.sessionId} still running`)}`;
			}
			if (state.exitCode !== undefined) {
				text += `\n${theme.fg("muted", `Exit code: ${state.exitCode}`)}`;
			}
			return reuseWriteStdinText(context?.lastComponent, text, 0);
		},
	};
	return tool;
}
