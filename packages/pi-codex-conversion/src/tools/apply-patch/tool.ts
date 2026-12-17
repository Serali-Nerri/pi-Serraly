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
import {
	ExecutePatchError,
	type ExecutePatchResult,
	type ParsedPatchAction,
} from "../../patch/types.ts";
import { getExperimentalToolSampling } from "../tool-sampling.ts";
import {
	recordApplyPatchDisplayInput,
	recordApplyPatchDisplayOutcome,
	shouldCompactApplyPatchDisplay,
} from "./display-broker.ts";
import { formatPatchTarget } from "./rendering.ts";
import { executePatchWithRust } from "./executor.ts";
import {
	addContextRecovery,
	buildPartialFailureMessage,
	diagnosePatchCause,
} from "./failure-diagnostics.ts";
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
			description:
				"*** Begin Patch / *** End Patch; Add (+ on every line)/Update/Delete File sections. *** Move to: path immediately follows its Update File header; requires a nonempty @@ hunk (one unchanged context line for pure moves). Hunks MUST follow file order and MUST NOT overlap, including context; merge overlapping hunks. Indentation is literal",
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
	customRustBinariesDir?: string | undefined;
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

function uniqueStrings(values: Array<string | undefined>): string[] {
	return Array.from(
		new Set(
			values.filter(
				(value): value is string =>
					typeof value === "string" && value.length > 0,
			),
		),
	);
}

function tryParsePatchActions(
	patchText: string,
): ParsedPatchAction[] | undefined {
	try {
		return parsePatchActions({ text: patchText });
	} catch {
		// The Rust helper remains authoritative for malformed patch errors.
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
		// The Rust helper remains authoritative for malformed patch errors.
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

function describeFailedActions(
	error: ExecutePatchError,
	cwd: string,
): string[] {
	return uniqueStrings(
		error.failures.map(({ action }) =>
			formatPatchTarget(
				action.path,
				action.type === "update" ? action.movePath : undefined,
				cwd,
			),
		),
	);
}

export type { ExecutePatchResult } from "../../patch/types.ts";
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
		description: "Patch files",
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
			let result: ExecutePatchResult;
			try {
				result = await withTouchedFileMutationQueues(
					ctx.cwd,
					parsedActions,
					() =>
						executePatchWithRust({
							cwd: ctx.cwd,
							patchText: typedParams.patchText,
							signal,
							customRustBinariesDir: options.customRustBinariesDir,
							parsedActions,
						}),
				);
			} catch (error) {
				if (error instanceof ExecutePatchError) {
					const partial = error.hasPartialSuccess();
					const failedTargets = describeFailedActions(error, ctx.cwd);
					const failedTargetSummary = failedTargets.join(", ");
					const { cause, hasActualSnippet } = await diagnosePatchCause({
						cwd: ctx.cwd,
						patchText: typedParams.patchText,
						cause: error.message,
						failedPaths: error.failures.map(({ action }) => action.path),
					});
					if (partial) {
						const recoveryMessage = buildPartialFailureMessage(
							error.result,
							failedTargetSummary,
							cause,
						);
						markApplyPatchPartialFailure(toolCallId, failedTargets);
						const details = {
							status: "partial_failure",
							result: error.result,
							failedTargets,
						} satisfies ApplyPatchPartialFailureDetails;
						recordApplyPatchDisplayOutcome(toolCallId, {
							content: recoveryMessage,
							details,
							error: recoveryMessage,
							isError: true,
						});
						return {
							isError: true,
							content: [{ type: "text", text: recoveryMessage }],
							details,
						};
					}
					const rawMessage = failedTargetSummary
						? `apply_patch failed while patching ${failedTargetSummary}: ${cause}`
						: `apply_patch failed: ${cause}`;
					const message = addContextRecovery(
						rawMessage,
						error.message,
						failedTargets,
						hasActualSnippet,
					);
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
			const summary =
				result.fuzz > 0
					? "Applied patch. Change details may be incomplete. Inspect the affected paths"
					: "OK";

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
