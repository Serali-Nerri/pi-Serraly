import { scriptErrorStatus } from "./exec-contract.ts";
import type { ToolDetailsMode } from "../../adapter/activation/config-contract.ts";
import { type Component, Container } from "@earendil-works/pi-tui";
import {
	clickToExpand,
	localExpansion,
	locallyExpanded,
} from "./local-expansion.js";
import {
	hiddenOutputHint,
	renderOutputPreview,
	renderTextAndImages,
	type RenderedToolContent,
} from "./render-content.js";
import type { CodeModeRenderTracker } from "./render-tracker.js";
import type { NestedRenderState } from "./trace-render-state.js";
import {
	type CodeModeNestedRenderStore,
	renderTraceAndOutput,
} from "./trace-rendering.js";
import type {
	CodeModeRenderContext,
	CodeModeRenderTheme,
	CodeModeToolDefinition,
	RuntimeToolTrace,
} from "./types.js";

interface CodeModeResultDetails {
	cellId?: string | undefined;
	status?: "running" | "yielded" | "terminated" | "result" | undefined;
	statusPrefix?: boolean | undefined;
	nestedFailureSummary?: boolean | undefined;
	untracedNestedFailureSummary?: string | undefined;
	deliveryPending?: boolean | undefined;
	notification?: boolean | undefined;
	traces?: RuntimeToolTrace[] | undefined;
	droppedTraceCount?: number | undefined;
	scriptError?: string | undefined;
}

class CodeModeResult extends Container {
	// UI instances belong to this row, not the evictable capture store shared by history.
	readonly traces = new Map<string, NestedRenderState>();
	lastMode: ToolDetailsMode | undefined;
	private invalidatingTraceId: string | undefined;

	readonly invalidateTrace = (
		traceId: string,
		propagate?: () => void,
	): void => {
		const state = this.traces.get(traceId);
		if (state) state.rendered = undefined;
		if (!propagate) return;
		const previous = this.invalidatingTraceId;
		this.invalidatingTraceId = traceId;
		try {
			propagate();
		} finally {
			this.invalidatingTraceId = previous;
		}
	};

	clearRenderedTraces(): void {
		for (const state of this.traces.values()) {
			state.rendered = undefined;
		}
	}

	override invalidate(): void {
		if (this.invalidatingTraceId === undefined) {
			this.clearRenderedTraces();
			super.invalidate();
			return;
		}
		const state = this.traces.get(this.invalidatingTraceId);
		state?.callComponent?.invalidate();
		state?.resultComponent?.invalidate();
	}
}

export function renderTrackedCodeModeResult(
	result: { content: RenderedToolContent[]; details?: unknown },
	options: { expanded: boolean; isPartial: boolean },
	theme: CodeModeRenderTheme,
	context: CodeModeRenderContext | undefined,
	tracker: CodeModeRenderTracker,
	renderStore: CodeModeNestedRenderStore,
	tools: CodeModeToolDefinition[] = [],
	mode: ToolDetailsMode = "preview",
): Component {
	const component =
		context?.lastComponent instanceof CodeModeResult
			? context.lastComponent
			: new CodeModeResult();
	const details = asDetails(result.details);
	if (!options.isPartial && context?.toolCallId) {
		tracker.finish(
			context.toolCallId,
			details.status === "yielded" ? "yielded" : "done",
		);
	}
	if (component.lastMode !== mode) {
		component.clearRenderedTraces();
		component.lastMode = mode;
	}
	if (details.traces && component.traces.size > 0) {
		const retained = new Set(details.traces.map((trace) => trace.id));
		for (const id of component.traces.keys()) {
			if (!retained.has(id)) component.traces.delete(id);
		}
	}
	component.clear();
	component.addChild(
		renderCodeModeResult(
			result,
			options,
			theme,
			context,
			tools,
			renderStore,
			mode,
			component.traces,
			component.invalidateTrace,
		),
	);
	return component;
}

function renderCodeModeResult(
	result: { content: RenderedToolContent[]; details?: unknown },
	options: { expanded: boolean; isPartial: boolean },
	theme: CodeModeRenderTheme,
	context: CodeModeRenderContext | undefined,
	tools: CodeModeToolDefinition[],
	renderStore: CodeModeNestedRenderStore,
	mode: ToolDetailsMode,
	traceStates: Map<string, NestedRenderState>,
	onTraceInvalidate: (traceId: string, propagate?: () => void) => void,
): Component {
	const details = asDetails(result.details);
	// Older results always carried a leading status block. Never strip user output from new results.
	const hasStatusPrefix =
		details.statusPrefix ??
		(details.status !== undefined && !details.notification);
	const content = hasStatusPrefix ? result.content.slice(1) : result.content;
	const textBlocks = content
		.filter((item) => item.type === "text" && typeof item.text === "string")
		.map((item) => item.text ?? "");
	const nestedFailure = details.nestedFailureSummary
		? (details.untracedNestedFailureSummary ?? textBlocks[0])
		: undefined;
	const outputBlocks = details.nestedFailureSummary
		? textBlocks.slice(1)
		: textBlocks;
	const tone = context?.isError
		? "error"
		: details.status === "yielded"
			? "accent"
			: "dim";
	const images = content.filter(
		(item): item is RenderedToolContent & { data: string; mimeType: string } =>
			item.type === "image" &&
			typeof item.data === "string" &&
			typeof item.mimeType === "string",
	);
	const view = localExpansion(context, options.expanded);
	const expanded = locallyExpanded(view, "output");
	const hasTraces =
		Boolean(details.traces?.length) || (details.droppedTraceCount ?? 0) > 0;
	const hidePreview =
		(mode === "minimal" || (mode === "compact" && hasTraces)) &&
		!expanded &&
		!context?.isError &&
		!details.scriptError &&
		!details.notification;
	const renderOutput = (
		visibleTraceText: ReadonlySet<string>,
		visibleTraceErrors: ReadonlySet<string>,
	) => {
		const status =
			details.scriptError && visibleTraceErrors.has(details.scriptError)
				? ""
				: statusText(details);
		const text = outputBlocks
			.filter((block) => !visibleTraceText.has(block))
			.join("\n");
		const outputText = [text, status].filter(Boolean).join("\n");
		if (!nestedFailure && !outputText) return undefined;
		const failureText = nestedFailure ? theme.fg("error", nestedFailure) : "";
		// Keep the full failure summary outside the width-limited output preview.
		if (!hidePreview && !expanded && !options.isPartial) {
			const preview = renderOutputPreview(
				outputText,
				theme,
				tone,
				context,
				mode === "compact" ? 3 : undefined,
			);
			if (!failureText)
				return preview && clickToExpand(preview, view, "output");
			const output = new Container();
			output.addChild(renderTextAndImages(failureText, [], theme));
			if (preview) output.addChild(preview);
			return clickToExpand(output, view, "output");
		}
		const body = hidePreview
			? [
					hiddenOutputHint(text, theme, context),
					status ? theme.fg(tone, status) : "",
				]
					.filter(Boolean)
					.join("\n")
			: outputText && theme.fg(tone, outputText);
		const displayText = [failureText, body].filter(Boolean).join("\n");
		if (!displayText) return undefined;
		return clickToExpand(
			renderTextAndImages(displayText, [], theme),
			view,
			"output",
		);
	};
	return renderTraceAndOutput(
		details.traces,
		details.droppedTraceCount ?? 0,
		tools,
		renderOutput,
		options,
		theme,
		context,
		images,
		renderStore,
		traceStates,
		onTraceInvalidate,
	);
}

function asDetails(value: unknown): CodeModeResultDetails {
	return value && typeof value === "object"
		? (value as CodeModeResultDetails)
		: {};
}

function statusText(details: CodeModeResultDetails): string {
	if (details.deliveryPending)
		return `Cell #${details.cellId} complete; results pending delivery`;
	if (details.scriptError) return scriptErrorStatus(details.scriptError);
	if (details.status === "yielded" && details.cellId)
		return `Cell #${details.cellId} still running`;
	if (details.status === "terminated")
		return details.cellId
			? `Cell #${details.cellId} terminated`
			: "Cell terminated";
	return "";
}
