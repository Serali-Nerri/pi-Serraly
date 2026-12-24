import { PATCH_DESCRIPTION, PATCH_SYNTAX } from "../../shared/tool-copy.ts";
import { obj, str } from "@earendil-works/pi-schema";
import {
	type ExtensionAPI,
	type KeybindingHints,
	type ToolDefinition,
	withFileMutationQueue,
} from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { parsePatchActions } from "../../patch/parser.ts";
import { resolvePatchPath } from "../../patch/paths.ts";
import type { ParsedPatchAction } from "../../patch/types.ts";
import { executePatch } from "../../shared/patch/executor.ts";
import { describeFailure } from "../../shared/patch/failure-diagnostics.ts";
import {
	ExecutePatchError,
	type ExecutePatchResult,
	type PatchOutcome,
} from "../../shared/patch/patch-outcome.ts";
import { getExperimentalToolSampling } from "../tool-sampling.ts";
import {
	recordApplyPatchDisplayInput,
	recordApplyPatchDisplayOutcome,
	shouldCompactApplyPatchDisplay,
} from "./display-broker.ts";
import { patchEnvironment } from "./environment.ts";
import {
	isApplyPatchToolDetails,
	markApplyPatchFailure,
	markApplyPatchPartialFailure,
	renderApplyPatchCallFromState,
	setApplyPatchRenderState,
	type ApplyPatchToolDetails,
	type ApplyPatchPartialFailureDetails,
	type ApplyPatchSuccessDetails,
} from "./render-state.ts";

const APPLY_PATCH_PARAMETERS = obj(
	{
		input: str({
			description: PATCH_SYNTAX,
		}),
	},
	{ open: true },
);

interface ApplyPatchRenderContextLike extends Partial<KeybindingHints> {
	toolCallId?: string | undefined;
	cwd?: string | undefined;
	executionStarted?: boolean | undefined;
	expanded?: boolean | undefined;
	argsComplete?: boolean | undefined;
}

type ApplyPatchToolDefinition = ToolDefinition<
	typeof APPLY_PATCH_PARAMETERS,
	ApplyPatchToolDetails
>;

export type ApplyPatchRenderCall = NonNullable<
	ApplyPatchToolDefinition["renderCall"]
>;
export type ApplyPatchRenderResult = NonNullable<
	ApplyPatchToolDefinition["renderResult"]
>;

export interface ApplyPatchToolOptions {
	promptSnippet?: boolean | undefined;
	showDiffWhenCollapsed?: boolean | undefined;
	renderCall?: ApplyPatchRenderCall | undefined;
	renderResult?: ApplyPatchRenderResult | undefined;
}

function parseApplyPatchParams(params: unknown): { patchText: string } {
	if (
		!params ||
		typeof params !== "object" ||
		!("input" in params) ||
		typeof params.input !== "string"
	) {
		throw new Error("apply_patch requires a string 'input' parameter");
	}
	return { patchText: params.input };
}

function prepareApplyPatchArguments(args: unknown): { input: string } {
	if (args && typeof args === "object") {
		if ("input" in args && typeof args.input === "string")
			return { input: args.input };
		if ("patchText" in args && typeof args.patchText === "string")
			return { input: args.patchText };
		if ("patch" in args && typeof args.patch === "string")
			return { input: args.patch };
	}
	return args as { input: string };
}

function summarizePatchCounts(result: ExecutePatchResult): string {
	return [
		`changed ${result.changedFiles.length} file${result.changedFiles.length === 1 ? "" : "s"}`,
		`created ${result.createdFiles.length}`,
		`deleted ${result.deletedFiles.length}`,
		`moved ${result.movedFiles.length}`,
	].join(", ");
}

function tryParsePatchActions(
	patchText: string,
): ParsedPatchAction[] | undefined {
	try {
		return parsePatchActions({ text: patchText });
	} catch {
		// The engine remains authoritative for malformed patch errors.
		return undefined;
	}
}

function touchedPatchPaths(
	cwd: string,
	parsedActions: readonly ParsedPatchAction[] | undefined,
): string[] {
	if (!parsedActions) return [];
	try {
		const paths = parsedActions.flatMap((action) => [
			action.path,
			action.movePath,
		]);
		return [
			...new Set(
				paths
					.filter((path): path is string => !!path)
					.map((patchPath) => resolvePatchPath({ cwd, patchPath })),
			),
		].sort();
	} catch {
		// The engine remains authoritative for malformed patch errors.
		return [];
	}
}

async function withTouchedFileMutationQueues<T>(
	cwd: string,
	parsedActions: readonly ParsedPatchAction[] | undefined,
	fn: () => Promise<T>,
): Promise<T> {
	const paths = touchedPatchPaths(cwd, parsedActions);
	const run = (index: number): Promise<T> =>
		index >= paths.length
			? fn()
			: withFileMutationQueue(paths[index]!, () => run(index + 1));
	return run(0);
}

export type { ExecutePatchResult } from "../../shared/patch/patch-outcome.ts";
export type {
	ApplyPatchPartialFailureDetails,
	ApplyPatchSuccessDetails,
	ApplyPatchToolDetails,
} from "./render-state.ts";
export {
	clearApplyPatchRenderState,
	isApplyPatchToolDetails,
} from "./render-state.ts";

const renderApplyPatchCallWithOptionalContext = (
	args: unknown,
	theme: { fg(role: string, text: string): string; bold(text: string): string },
	context?: ApplyPatchRenderContextLike,
	options: ApplyPatchToolOptions = {},
) =>
	new Text(
		renderApplyPatchCallFromState(
			args && typeof args === "object" && "input" in args
				? { input: args.input }
				: {},
			theme,
			{ ...context, showCollapsedDiff: options.showDiffWhenCollapsed },
		),
		0,
		0,
	);

function renderCompactApplyPatchCall(theme: {
	fg(role: string, text: string): string;
	bold(text: string): string;
}): Text {
	return new Text(`${theme.fg("dim", "•")} ${theme.bold("Patching")}`, 0, 0);
}

export function createApplyPatchTool(
	options: ApplyPatchToolOptions = {},
): ApplyPatchToolDefinition {
	const constrainedSampling = getExperimentalToolSampling("apply_patch");
	const compactRendering = (context?: ApplyPatchRenderContextLike) =>
		shouldCompactApplyPatchDisplay(
			context?.toolCallId,
			context?.executionStarted,
		);
	const defaultRenderCall: ApplyPatchRenderCall = (args, theme, context) =>
		compactRendering(context)
			? renderCompactApplyPatchCall(theme)
			: renderApplyPatchCallWithOptionalContext(args, theme, context, options);
	const defaultRenderResult: ApplyPatchRenderResult = (
		result,
		{ isPartial },
		theme,
		context,
	) => {
		if (compactRendering(context)) {
			if (isPartial) return renderCompactApplyPatchCall(theme);
			if (isApplyPatchToolDetails(result.details)) {
				if (result.details.status === "partial_failure")
					return new Text(theme.fg("error", "• Patch partially failed"), 0, 0);
				return new Text(
					theme.fg(
						"dim",
						`• Applied patch (${summarizePatchCounts(result.details.result)})`,
					),
					0,
					0,
				);
			}
			if (context.isError)
				return new Text(theme.fg("error", "• Patch failed"), 0, 0);
			return new Container();
		}
		if (isPartial)
			return new Text(
				`${theme.fg("dim", "•")} ${theme.bold("Patching")}`,
				0,
				0,
			);
		return new Container();
	};
	return {
		name: "apply_patch",
		label: "apply_patch",
		description: PATCH_DESCRIPTION,
		...(options.promptSnippet === false
			? {}
			: { promptSnippet: "Edit files with patch" }),
		parameters: APPLY_PATCH_PARAMETERS,
		...(constrainedSampling ? { constrainedSampling } : {}),
		executionMode: "sequential",
		prepareArguments: prepareApplyPatchArguments,
		async execute(toolCallId, params, signal, _onUpdate, ctx) {
			if (signal?.aborted) throw new Error("apply_patch aborted");

			const typedParams = parseApplyPatchParams(params);
			const parsedActions = tryParsePatchActions(typedParams.patchText);
			recordApplyPatchDisplayInput(toolCallId, typedParams.patchText);
			setApplyPatchRenderState(
				toolCallId,
				typedParams.patchText,
				ctx.cwd,
				"pending",
				undefined,
				parsedActions,
			);
			const env = patchEnvironment(ctx.cwd, signal);
			let outcome: PatchOutcome;
			try {
				outcome = await withTouchedFileMutationQueues(
					ctx.cwd,
					parsedActions,
					() => executePatch(env, typedParams.patchText),
				);
			} catch (error) {
				if (error instanceof ExecutePatchError) {
					const { message, failedTargets } = describeFailure(env, error);
					if (error.hasPartialSuccess()) {
						markApplyPatchPartialFailure(toolCallId, failedTargets);
						const details = {
							status: "partial_failure",
							result: error.result,
							failedTargets,
						} satisfies ApplyPatchPartialFailureDetails;
						recordApplyPatchDisplayOutcome(toolCallId, {
							content: message,
							details,
							error: message,
							isError: true,
						});
						return {
							isError: true,
							content: [{ type: "text", text: message }],
							details,
						};
					}
					markApplyPatchFailure(toolCallId, "failed", failedTargets);
					recordApplyPatchDisplayOutcome(toolCallId, {
						error: message,
						isError: true,
					});
					throw new Error(message);
				}
				markApplyPatchFailure(toolCallId, "failed");
				recordApplyPatchDisplayOutcome(toolCallId, {
					error: error instanceof Error ? error.message : String(error),
					isError: true,
				});
				throw error;
			}
			const { result } = outcome;
			const summary = outcome.exact
				? "OK"
				: "Applied patch. Change details may be incomplete. Inspect the affected paths";

			const details = {
				status: "success",
				result,
			} satisfies ApplyPatchSuccessDetails;
			recordApplyPatchDisplayOutcome(toolCallId, {
				content: summary,
				details,
				isError: false,
			});
			return { content: [{ type: "text", text: summary }], details };
		},
		renderCall: options.renderCall ?? defaultRenderCall,
		renderResult: options.renderResult ?? defaultRenderResult,
	} satisfies ApplyPatchToolDefinition;
}

export function registerApplyPatchResultEvent(pi: ExtensionAPI): void {
	pi.on("tool_result", (event) => {
		if (
			event.toolName === "apply_patch" &&
			isApplyPatchToolDetails(event.details) &&
			event.details.status === "partial_failure"
		) {
			return { isError: true };
		}
		return undefined;
	});
}
