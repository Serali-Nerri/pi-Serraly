import { visibleText } from "../../shared/psychoscript-runtime.ts";
import type { RuntimeToolResult, RuntimeToolTrace } from "./types.js";

const MAX_TRACE_TEXT_CHARS = 32_768;
const MAX_TRACE_DETAILS_CHARS = 65_536;
const MAX_SERIALIZED_NODES = 4_096;

export function toolResultFromValue(value: unknown): RuntimeToolResult {
	return {
		content: [
			{
				type: "text",
				text:
					typeof value === "string"
						? value
						: safeStringify(value, "(non-serializable tool result)"),
			},
		],
	};
}

export function cloneTrace(trace: RuntimeToolTrace): RuntimeToolTrace {
	return {
		...trace,
		...(trace.nativeCallIds ? { nativeCallIds: [...trace.nativeCallIds] } : {}),
		...(trace.emittedImages
			? { emittedImages: trace.emittedImages.map((img) => ({ ...img })) }
			: {}),
		...(trace.result
			? {
					result: {
						...trace.result,
						content: trace.result.content.map((item) => ({ ...item })),
					},
				}
			: {}),
	};
}

export function boundRuntimeToolResult(
	result: RuntimeToolResult,
	imageCharsRemaining: number,
): RuntimeToolResult {
	let textRemaining = MAX_TRACE_TEXT_CHARS;
	let imageRemaining = imageCharsRemaining;
	let omittedImages = 0;
	const content: RuntimeToolResult["content"] = [];
	for (const item of result.content) {
		if (item.type === "text" && typeof item.text === "string") {
			const text = truncateTraceText(item.text, textRemaining);
			textRemaining = Math.max(0, textRemaining - text.length);
			if (text) content.push({ ...item, text });
			continue;
		}
		if (item.type === "image" && typeof item.data === "string") {
			if (item.data.length <= imageRemaining) {
				imageRemaining -= item.data.length;
				content.push({ ...item });
			} else {
				omittedImages += 1;
			}
			continue;
		}
		content.push(
			sanitizeValue(item, {
				remaining: MAX_TRACE_TEXT_CHARS,
			}) as RuntimeToolResult["content"][number],
		);
	}
	if (omittedImages > 0) {
		content.push({
			type: "text",
			text: `[${omittedImages} nested image${omittedImages === 1 ? "" : "s"} omitted from trace]`,
		});
	}
	return {
		content,
		...(result.details === undefined
			? {}
			: {
					details: sanitizeValue(result.details, {
						remaining: MAX_TRACE_DETAILS_CHARS,
					}),
				}),
	};
}

export function truncateTraceText(text: string, remaining: number): string {
	if (remaining <= 0) return "";
	text = visibleText(text);
	if (text.length <= remaining) return text;
	const marker = "\n[Trace output truncated]";
	return `${text.slice(0, Math.max(0, remaining - marker.length))}${marker}`;
}

export function sanitizeTraceInput(value: unknown, maxChars: number): unknown {
	return sanitizeValue(value, { remaining: maxChars });
}

interface SerializationBudget {
	remaining: number;
	nodesRemaining?: number;
	seen?: WeakSet<object>;
	depth?: number;
}

function sanitizeValue(value: unknown, budget: SerializationBudget): unknown {
	const depth = budget.depth ?? 0;
	const nodesRemaining = budget.nodesRemaining ?? MAX_SERIALIZED_NODES;
	if (nodesRemaining <= 0 || budget.remaining <= 0) return "[value limit]";
	budget.nodesRemaining = nodesRemaining - 1;
	budget.remaining = Math.max(0, budget.remaining - 1);
	if (value === null || value === undefined || typeof value === "boolean")
		return value;
	if (typeof value === "number") {
		budget.remaining = Math.max(0, budget.remaining - 8);
		return Number.isFinite(value) ? value : String(value);
	}
	if (
		typeof value === "bigint" ||
		typeof value === "symbol" ||
		typeof value === "function"
	)
		return sanitizeValue(String(value), budget);
	if (typeof value === "string") {
		const text = visibleText(value);
		const available = Math.max(0, budget.remaining);
		budget.remaining -= Math.min(text.length, available);
		return text.length <= available
			? text
			: `${text.slice(0, Math.max(0, available - 21))}[value truncated]`;
	}
	if (depth >= 12) return "[depth limit]";
	if (typeof value !== "object") return String(value);
	const seen = budget.seen ?? new WeakSet<object>();
	if (seen.has(value)) return "[circular]";
	seen.add(value);
	const childBudget = { ...budget, seen, depth: depth + 1 };
	if (Array.isArray(value)) {
		const output: unknown[] = [];
		for (let index = 0; index < value.length; index++) {
			if (budget.remaining <= 0 || (budget.nodesRemaining ?? 0) <= 0) {
				output.push("[values omitted]");
				break;
			}
			output.push(sanitizeValue(value[index], childBudget));
			budget.remaining = childBudget.remaining;
			budget.nodesRemaining = childBudget.nodesRemaining ?? 0;
		}
		return output;
	}
	if (value instanceof Date) return value.toISOString();
	const output: Record<string, unknown> = {};
	try {
		for (const key of Object.keys(value)) {
			if (budget.remaining <= 0 || (budget.nodesRemaining ?? 0) <= 0) {
				output["trace_truncated"] = true;
				break;
			}
			if (key === "codexAudio" || key === "audio_url") continue;
			if (key === "data") {
				const typeDescriptor = Object.getOwnPropertyDescriptor(value, "type");
				if (typeDescriptor?.get && !Object.hasOwn(output, "type")) continue;
				if (typeDescriptor?.value === "audio" || output["type"] === "audio")
					continue;
			}
			childBudget.remaining = Math.max(
				0,
				childBudget.remaining - key.length - 1,
			);
			output[key] = sanitizeValue(Reflect.get(value, key), childBudget);
			budget.remaining = childBudget.remaining;
			budget.nodesRemaining = childBudget.nodesRemaining ?? 0;
		}
	} catch {
		return "[unavailable object]";
	}
	return output;
}

function safeStringify(value: unknown, fallback: string): string {
	try {
		return (
			JSON.stringify(
				sanitizeValue(value, { remaining: MAX_TRACE_TEXT_CHARS }),
			) ?? fallback
		);
	} catch {
		return fallback;
	}
}
