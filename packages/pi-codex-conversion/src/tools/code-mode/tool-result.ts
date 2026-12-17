import { withToolAudioDetails } from "@howaboua/pi-codex-wire/audio";
import {
	DEFAULT_EXEC_OUTPUT_TOKENS,
	MAX_EXEC_OUTPUT_TOKENS,
} from "./exec-contract.ts";
import { omitAudioUrls } from "./content-output.ts";
import { budgetOutput } from "./output-budget.ts";
import { referenceEmittedTraceImages } from "./trace-images.js";
import { serializableTraces } from "./trace-store.js";
import type {
	RuntimeContentItem,
	RuntimeNestedFailure,
	RuntimeResponse,
} from "./types.js";
import { formatRunningShellGuidance } from "../exec/format.ts";

const MAX_OUTPUT_IMAGE_COUNT = 4;
const MAX_OUTPUT_IMAGE_CHARS = 16 * 1024 * 1024;

export function toCodeModeToolResult(
	response: RuntimeResponse,
	audioAvailable: boolean,
	compact: boolean,
	maxTokens?: number,
) {
	const scriptError =
		response.kind === "result"
			? withScriptErrorRecovery(
					response.errorText && omitAudioUrls(response.errorText),
				)
			: undefined;
	const status = scriptError
		? `Script error: ${scriptError}`
		: response.kind === "yielded"
			? `Exec cell "${response.cellId}" running. Call wait once near expected completion. Do not loop short waits or run a shell sleep.`
			: response.kind === "terminated"
				? "Script terminated"
				: undefined;
	const failures = response.nestedFailures ?? [];
	const omittedFailures = response.omittedNestedFailures ?? 0;
	const nestedFailures = summarizeNestedFailures(failures, omittedFailures);
	const untracedFailures = failures.some((failure) => failure.tracedCount)
		? (summarizeNestedFailures(failures, omittedFailures, true) ?? "")
		: undefined;
	const outputTokens = Math.min(
		MAX_EXEC_OUTPUT_TOKENS,
		Math.max(
			1,
			maxTokens ?? response.maxOutputTokens ?? DEFAULT_EXEC_OUTPUT_TOKENS,
		),
	);
	const prefix = [
		...(status ? [{ type: "text" as const, text: status }] : []),
		...(nestedFailures
			? [{ type: "text" as const, text: nestedFailures }]
			: []),
		...(response.execSessionIds?.length
			? [
					{
						type: "text" as const,
						text: formatRunningShellGuidance(response.execSessionIds, compact),
					},
				]
			: []),
	];
	const { content, audioItems } = budgetOutput(
		boundedCodeModeContent(response.contentItems),
		outputTokens,
		audioAvailable,
		prefix,
	);
	const hasOutput = content.some(
		(item) => item.type !== "text" || item.text.length > 0,
	);
	const empty = audioItems.length === 0 && !hasOutput;
	if (empty)
		content.unshift({
			type: "text",
			text: response.contentItems.length > 0 ? "(empty output)" : "OK",
		});
	else if (!hasOutput)
		content.push({
			type: "text",
			text: `[${audioItems.length} audio clip${audioItems.length === 1 ? "" : "s"} attached]`,
		});
	return {
		...(scriptError ? { isError: true } : {}),
		...(response.terminate && response.kind === "result" && !scriptError
			? { terminate: true }
			: {}),
		content,
		details: withToolAudioDetails(
			{
				codeMode: true,
				cellId: response.cellId,
				...(response.opaqueOutputs?.length
					? {
							opaqueOutputs: response.opaqueOutputs,
							opaqueScope: response.opaqueScope,
						}
					: {}),
				status: response.kind,
				...(response.vmReset ? { vmReset: true } : {}),
				...(nestedFailures ? { nestedFailureSummary: true } : {}),
				...(untracedFailures !== undefined
					? { untracedNestedFailureSummary: untracedFailures }
					: {}),
				...(response.opaqueDeliveryId
					? { opaqueDeliveryId: response.opaqueDeliveryId }
					: {}),
				statusPrefix: Boolean(status) || empty,
				...(response.traces
					? {
							traces: serializableTraces(
								referenceEmittedTraceImages(
									response.traces,
									content.filter((item) => item.type === "image"),
								),
							),
						}
					: {}),
				...(response.droppedTraceCount
					? { droppedTraceCount: response.droppedTraceCount }
					: {}),
				...(scriptError ? { scriptError } : {}),
			},
			audioItems,
		),
	};
}

function summarizeNestedFailures(
	failures: RuntimeNestedFailure[],
	omitted: number,
	untracedOnly = false,
): string | undefined {
	const lines: string[] = [];
	for (const { name, error, count, tracedCount = 0 } of failures) {
		const remaining = untracedOnly ? count - tracedCount : count;
		if (remaining > 0)
			lines.push(
				`- ${name}${remaining > 1 ? ` (${remaining} calls)` : ""}: ${error}`,
			);
	}
	if (omitted)
		lines.push(
			`- ${omitted} more failed call${omitted === 1 ? "" : "s"} omitted`,
		);
	if (lines.length === 0) return undefined;
	return `Nested tool failures (the cell may have handled them):\n${lines.join("\n")}`;
}

export function boundedCodeModeContent(items: RuntimeContentItem[]) {
	let imageChars = 0;
	let imageCount = 0;
	let omittedImages = 0;
	const output = items
		.map((item) => {
			if (item.type === "input_audio" && typeof item.audio_url === "string")
				return { type: "input_audio" as const, audio_url: item.audio_url };
			const content = toPiContent(item);
			if (content?.type !== "image") return content;
			if (
				imageCount >= MAX_OUTPUT_IMAGE_COUNT ||
				imageChars + content.data.length > MAX_OUTPUT_IMAGE_CHARS
			) {
				omittedImages++;
				return undefined;
			}
			imageCount++;
			imageChars += content.data.length;
			return content;
		})
		.filter((item): item is NonNullable<typeof item> => Boolean(item));
	if (omittedImages > 0)
		output.push({
			type: "text",
			text: `[${omittedImages} image${omittedImages === 1 ? "" : "s"} omitted]`,
		});
	return output;
}

function withScriptErrorRecovery(
	errorText: string | undefined,
): string | undefined {
	if (
		!errorText ||
		!/(?:Identifier ['"][^'"]+['"] has already been declared|\bTS2451\b.*Cannot redeclare block-scoped variable)/.test(
			errorText,
		)
	)
		return errorText;
	return `${errorText}\nRetry: wrap one-off code in { ... }. For a new persistent binding, pick a different name.`;
}

function toPiContent(item: RuntimeContentItem):
	| { type: "text"; text: string }
	| {
			type: "image";
			data: string;
			mimeType: string;
			detail?: "auto" | "high" | "original";
	  }
	| undefined {
	if (item.type === "input_text" && typeof item.text === "string")
		return { type: "text", text: omitAudioUrls(item.text) };
	if (item.type === "input_image" && typeof item.image_url === "string") {
		const match = item.image_url.match(/^data:([^;,]+);base64,(.+)$/s);
		if (match)
			return {
				type: "image",
				mimeType: match[1]!,
				data: match[2]!,
				...(item.detail && item.detail !== "low"
					? { detail: item.detail }
					: {}),
			};
	}
	return undefined;
}
