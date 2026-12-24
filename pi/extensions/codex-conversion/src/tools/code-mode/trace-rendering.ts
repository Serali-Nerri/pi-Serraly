import {
	type Component,
	Container,
	Spacer,
	Text,
} from "@earendil-works/pi-tui";
import { renderOutputPreview, renderTextAndImages } from "./render-content.js";
import { renderTerminalOutput } from "../exec/output.ts";
import {
	clickToExpand,
	localExpansion,
	locallyExpanded,
} from "./local-expansion.js";
import {
	matchEmittedImages,
	restoreEmittedTraceImages,
} from "./trace-images.js";
import {
	CodeModeNestedRenderStore,
	type NestedRenderState,
} from "./trace-render-state.js";
import type {
	CodeModeRenderContext,
	CodeModeNestedRenderContext,
	CodeModeRenderTheme,
	CodeModeToolDefinition,
	ProgrammaticCodeModeToolDefinition,
	RuntimeToolTrace,
	RuntimeToolResult,
} from "./types.js";

export { CodeModeNestedRenderStore } from "./trace-render-state.js";

type OuterImages = Parameters<typeof matchEmittedImages>[0];

export function renderTraceAndOutput(
	traces: RuntimeToolTrace[] | undefined,
	droppedTraceCount: number,
	tools: CodeModeToolDefinition[],
	renderOutput: (
		visibleTraceText: ReadonlySet<string>,
		visibleTraceErrors: ReadonlySet<string>,
	) => Component | undefined,
	options: { expanded: boolean; isPartial: boolean },
	theme: CodeModeRenderTheme,
	context: CodeModeRenderContext | undefined,
	images: OuterImages,
	renderStore: CodeModeNestedRenderStore,
	traceStates: Map<string, NestedRenderState>,
	onTraceInvalidate?: (traceId: string, propagate?: () => void) => void,
): Component {
	const view = localExpansion(context, options.expanded);
	if (traces) {
		const regions = new Set(traces.map((trace) => `trace:${trace.id}`));
		for (const region of view.choices.keys()) {
			if (region.startsWith("trace:") && !regions.has(region))
				view.choices.delete(region);
		}
	}
	const visibleTraceText = new Set<string>();
	const visibleTraceErrors = new Set<string>();
	if (!traces?.length && droppedTraceCount === 0)
		return (
			renderOutput(visibleTraceText, visibleTraceErrors) ?? new Container()
		);
	const byName = new Map(tools.map((tool) => [tool.name, tool]));
	const container = new Container();
	const match = images.length > 0 ? matchEmittedImages(images) : undefined;
	if (droppedTraceCount > 0) {
		container.addChild(
			new Text(
				theme.fg(
					"muted",
					`… ${droppedTraceCount} earlier nested call${droppedTraceCount === 1 ? "" : "s"} omitted`,
				),
				0,
				0,
			),
		);
	}
	for (const trace of traces ?? []) {
		const region = `trace:${trace.id}`;
		const rendered = renderTrace(
			trace,
			byName.get(trace.name),
			{ ...options, expanded: locallyExpanded(view, region) },
			theme,
			context,
			images,
			match,
			renderStore,
			traceStates,
			visibleTraceText,
			visibleTraceErrors,
			onTraceInvalidate,
		);
		const block = new Container();
		for (const component of rendered) block.addChild(component);
		container.addChild(clickToExpand(block, view, region));
	}
	const output = renderOutput(visibleTraceText, visibleTraceErrors);
	if (output) {
		container.addChild(new Spacer(1));
		container.addChild(output);
	}
	return container;
}

function renderTrace(
	trace: RuntimeToolTrace,
	tool: CodeModeToolDefinition | undefined,
	options: { expanded: boolean; isPartial: boolean },
	theme: CodeModeRenderTheme,
	context: CodeModeRenderContext | undefined,
	images: OuterImages,
	match: ReturnType<typeof matchEmittedImages> | undefined,
	renderStore: CodeModeNestedRenderStore,
	traceStates: Map<string, NestedRenderState>,
	visibleTraceText: Set<string>,
	visibleTraceErrors: Set<string>,
	onTraceInvalidate:
		| ((traceId: string, propagate?: () => void) => void)
		| undefined,
): Component[] {
	// Pi renders emitted media. Never display an unrequested preview from a nested call.
	const showResult = trace.name !== "view_media";
	const programmatic =
		!trace.preview && isProgrammaticTool(tool) ? tool : undefined;
	const captured = renderStore.get(trace.id);
	let renderState = traceStates.get(trace.id);
	if (!renderState) {
		renderState = { state: {} };
		traceStates.set(trace.id, renderState);
	}
	renderState.invalidate = context?.invalidate;
	renderState.onTraceInvalidate = onTraceInvalidate;
	const rendererResult = withoutEmittedImages(
		captured.result ?? restoreEmittedTraceImages(trace, images),
		match,
	);
	const rendererInput = captured.input ?? trace.input;
	const toolCallId = trace.nativeCallIds?.at(-1) ?? trace.id;
	const preview = Boolean(trace.preview);
	const showImages = context?.showImages ?? true;
	const cwd = context?.cwd ?? "";
	const cached = renderState.rendered;
	if (
		cached &&
		cached.name === trace.name &&
		cached.status === trace.status &&
		cached.preview === preview &&
		cached.error === trace.error &&
		cached.toolCallId === toolCallId &&
		cached.programmatic === programmatic &&
		cached.inputRevision === captured.inputRevision &&
		Object.is(cached.traceInput, trace.input) &&
		(rendererResult
			? sameRuntimeToolResult(cached.result?.deref(), rendererResult)
			: !cached.result) &&
		cached.expanded === options.expanded &&
		cached.isPartial === options.isPartial &&
		cached.showImages === showImages &&
		cached.theme === theme &&
		cached.cwd === cwd &&
		cached.keyHint === context?.keyHint &&
		cached.keyText === context?.keyText
	) {
		for (const text of cached.visibleTraceText) visibleTraceText.add(text);
		for (const error of cached.visibleTraceErrors)
			visibleTraceErrors.add(error);
		return cached.components;
	}
	const traceId = trace.id;
	const traceState = renderState;
	const traceInvalidate =
		traceState.traceInvalidate ??
		(traceState.traceInvalidate = () => {
			if (traceState.onTraceInvalidate) {
				traceState.onTraceInvalidate(traceId, traceState.invalidate);
			} else {
				traceState.rendered = undefined;
				traceState.invalidate?.();
			}
		});
	const partial = trace.status === "running" || trace.status === "blocked";
	const renderContext: CodeModeNestedRenderContext = {
		...(context?.keyHint ? { keyHint: context.keyHint } : {}),
		...(context?.keyText ? { keyText: context.keyText } : {}),
		toolCallId,
		cwd,
		state: renderState.state,
		executionStarted: true,
		argsComplete: true,
		isPartial: partial,
		expanded: options.expanded,
		showImages,
		isError: trace.status === "error",
		isBlocked: trace.status === "blocked",
		args: rendererInput,
		invalidate: traceInvalidate,
	};
	let call: Component;
	try {
		call = programmatic?.renderCall
			? programmatic.renderCall(rendererInput, theme, {
					...renderContext,
					lastComponent: renderState.callComponent,
				})
			: renderGenericTraceCall(trace, theme, options.expanded);
		if (programmatic?.renderCall) renderState.callComponent = call;
	} catch {
		if (programmatic?.renderCall) renderState.callComponent = undefined;
		call = renderGenericTraceCall(trace, theme, options.expanded);
	}
	const components = [call];
	const localVisibleText = new Set<string>();
	const localVisibleErrors = new Set<string>();
	const fullResult =
		!trace.preview &&
		options.expanded &&
		!options.isPartial &&
		trace.status === "done";
	let customResultRendered = false;
	if (trace.status === "error") {
		// A custom result renderer may omit the error or show a success summary.
		renderState.resultComponent = undefined;
		const error =
			trace.error ||
			(rendererResult && traceResultText(rendererResult)) ||
			`${trace.name} failed`;
		components.push(new Text(theme.fg("error", error), 4, 0));
		localVisibleErrors.add(error);
	} else if (showResult && rendererResult && programmatic?.renderResult) {
		try {
			const resultComponent = programmatic.renderResult(
				rendererResult,
				{ expanded: options.expanded, isPartial: partial },
				theme,
				{
					...renderContext,
					// Like Pi's native row, this wrapper owns result-content images.
					showImages: rendererResult.content.some(
						(item) => item.type === "image",
					)
						? false
						: renderContext.showImages,
					lastComponent: renderState.resultComponent,
				},
			);
			renderState.resultComponent = resultComponent;
			components.push(resultComponent);
			customResultRendered = true;
			if (programmatic.rendererOwnsText && trace.status === "done") {
				const text = traceResultText(rendererResult);
				if (text) localVisibleText.add(text);
			}
			// Shell renderers show the complete output and exit status in a Text;
			// a hidden exec_command result instead returns an empty Container.
			if (
				fullResult &&
				programmatic.textOutput &&
				resultComponent instanceof Text
			)
				recordVisibleShellOutput(trace, rendererResult, localVisibleText, true);
		} catch {
			renderState.resultComponent = undefined;
			// An extension renderer must not break the whole transcript.
		}
	}
	if (
		showResult &&
		trace.status !== "error" &&
		rendererResult &&
		!customResultRendered
	) {
		const text = traceResultText(rendererResult);
		// Custom renderers can omit or transform text; only the full generic
		// renderer proves which bytes are visible.
		if (fullResult && text) {
			localVisibleText.add(text);
			recordVisibleShellOutput(trace, rendererResult, localVisibleText);
		}
		components.push(
			renderGenericTraceResult(
				rendererResult,
				text,
				theme,
				options.expanded || partial,
				context,
				renderState,
			),
		);
	}
	if (
		showResult &&
		(customResultRendered || trace.status === "error") &&
		rendererResult &&
		context?.showImages !== false
	) {
		const traceImages = rendererResult.content.filter(
			(item) => item.type === "image",
		);
		if (traceImages.length)
			components.push(
				renderTextAndImages(
					"",
					traceImages,
					theme,
					(renderState.images ??= []),
				),
			);
	}
	for (const text of localVisibleText) visibleTraceText.add(text);
	for (const error of localVisibleErrors) visibleTraceErrors.add(error);
	renderState.rendered = {
		name: trace.name,
		status: trace.status,
		preview,
		error: trace.error,
		toolCallId,
		programmatic,
		inputRevision: captured.inputRevision,
		traceInput: trace.input,
		result: rendererResult && new WeakRef(rendererResult),
		expanded: options.expanded,
		isPartial: options.isPartial,
		showImages,
		theme,
		cwd,
		keyHint: context?.keyHint,
		keyText: context?.keyText,
		components,
		visibleTraceText: [...localVisibleText],
		visibleTraceErrors: [...localVisibleErrors],
	};
	return components;
}

function recordVisibleShellOutput(
	trace: RuntimeToolTrace,
	result: RuntimeToolResult,
	visible: Set<string>,
	custom = false,
): void {
	if (trace.name !== "exec_command" && trace.name !== "write_stdin") return;
	const text = traceResultText(result);
	const marker = "Exit code: 0\nOutput:\n";
	const details =
		result.details && typeof result.details === "object"
			? (result.details as Record<string, unknown>)
			: undefined;
	let output: string | undefined;
	if (text.startsWith(marker)) {
		output = text.slice(marker.length);
	} else if (
		details &&
		typeof details["output"] === "string" &&
		details["exit_code"] === 0 &&
		details["session_id"] === undefined &&
		!details["truncated"]
	) {
		output = details["output"];
	} else {
		return;
	}
	if (custom) {
		if (
			!details ||
			details["output"] !== output ||
			details["exit_code"] !== 0 ||
			renderTerminalOutput(output) !== output
		)
			return;
	}
	if (output) visible.add(output);
	else visible.add('{"exit_code":0}');
	visible.add('{"exit_code":0}\nOutput:\n' + output);
	visible.add(JSON.stringify({ output, exit_code: 0 }));
}

function withoutEmittedImages(
	result: RuntimeToolResult | undefined,
	match: ReturnType<typeof matchEmittedImages> | undefined,
): RuntimeToolResult | undefined {
	if (!result || !match) return result;
	const content = result.content.filter(
		(item) => item.type !== "image" || match(item) < 0,
	);
	return content.length === result.content.length
		? result
		: { ...result, content };
}

function sameRuntimeToolResult(
	a: RuntimeToolResult | undefined,
	b: RuntimeToolResult | undefined,
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (a.terminate !== b.terminate || a.details !== b.details) return false;
	if (a.content.length !== b.content.length) return false;
	for (let i = 0; i < a.content.length; i++) {
		const left = a.content[i]!;
		const right = b.content[i]!;
		if (left === right) continue;
		if (left.type !== right.type) return false;
		if (left.type === "text" && right.type === "text") {
			if (left.text !== right.text) return false;
		} else if (left.type === "image" && right.type === "image") {
			if (left.mimeType !== right.mimeType || left.data !== right.data)
				return false;
		} else {
			return false;
		}
	}
	return true;
}

function renderGenericTraceCall(
	trace: RuntimeToolTrace,
	theme: CodeModeRenderTheme,
	expanded: boolean,
): Text {
	const verb =
		trace.status === "running"
			? "Running"
			: trace.status === "blocked"
				? "Blocked"
				: trace.status === "error"
					? "Failed"
					: "Ran";
	let text = `${theme.fg("dim", "•")} ${theme.bold(`${verb} ${trace.name}`)}`;
	if (expanded) {
		const input =
			typeof trace.input === "string"
				? trace.input
				: safeRenderString(trace.input);
		if (input) text += `\n${theme.fg("dim", input)}`;
	}
	return new Text(text, 0, 0);
}

function traceResultText(result: RuntimeToolResult): string {
	return result.content
		.filter((item) => item.type === "text")
		.map((item) => item.text)
		.join("\n");
}

function renderGenericTraceResult(
	result: RuntimeToolResult,
	text: string,
	theme: CodeModeRenderTheme,
	full: boolean,
	context: CodeModeRenderContext | undefined,
	renderState: NestedRenderState,
): Component {
	const images =
		context?.showImages === false
			? []
			: result.content.filter(
					(item): item is typeof item & { data: string; mimeType: string } =>
						item.type === "image" &&
						typeof item.data === "string" &&
						typeof item.mimeType === "string",
				);
	// An image-only result has no text body or spacer above its first image.
	return renderTextAndImages(
		full
			? text && theme.fg("dim", text)
			: renderOutputPreview(text, theme, "dim", context),
		images,
		theme,
		(renderState.images ??= []),
	);
}

function isProgrammaticTool(
	tool: CodeModeToolDefinition | undefined,
): tool is ProgrammaticCodeModeToolDefinition {
	return Boolean(tool && "invoke" in tool);
}

function safeRenderString(value: unknown): string {
	try {
		return JSON.stringify(value) ?? String(value ?? "");
	} catch {
		return "[unavailable input]";
	}
}
