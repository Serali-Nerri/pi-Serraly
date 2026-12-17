import type {
	RuntimeResponse,
	RuntimeToolResult,
	RuntimeToolTrace,
	ToolExecutionContext,
} from "./types.js";
import {
	boundRuntimeToolResult,
	cloneTrace,
	sanitizeTraceInput,
} from "./trace-values.js";

const MAX_TRACE_COUNT = 50;
const MAX_TRACE_INPUT_CHARS = 16_384;
const MAX_TRACE_IMAGE_CHARS = 16 * 1024 * 1024;
const MAX_SAVED_FIELD_BYTES = 1024;
const MAX_SAVED_TEXT_BYTES = 2048;

// Pi hands the same details to tool_result, live renderers and SessionManager.
// Only project at JSON encoding, never in the live array or a cell's wait state.
export function serializableTraces(
	traces: RuntimeToolTrace[],
): RuntimeToolTrace[] {
	return Object.defineProperty([...traces], "toJSON", {
		value(this: RuntimeToolTrace[]) {
			return this.map(savedTrace);
		},
	});
}

function savedTrace(trace: RuntimeToolTrace): RuntimeToolTrace {
	const saved = { ...trace };
	if (
		typeof saved.error === "string" &&
		Buffer.byteLength(saved.error, "utf8") > MAX_SAVED_TEXT_BYTES
	) {
		saved.error = `${saved.error.slice(0, 512).replace(/[\uD800-\uDBFF]$/, "")}\n[Trace error truncated]`;
		saved.preview = true;
	}
	if (
		Buffer.byteLength(JSON.stringify(trace.input) ?? "") > MAX_SAVED_FIELD_BYTES
	) {
		saved.input = undefined;
		saved.preview = true;
	}
	const result = trace.result;
	if (!Array.isArray(result?.content)) return saved;
	if (
		Buffer.byteLength(JSON.stringify(result.details) ?? "") >
		MAX_SAVED_FIELD_BYTES
	) {
		saved.result = { ...result, details: undefined };
		saved.preview = true;
	}
	// Emitted images already live in the outer result. Remaining images
	// were only inspected inside the cell and need no saved copy.
	const content = result.content.filter((item) => item.type === "text");
	const first = content[0];
	if (
		first &&
		Buffer.byteLength(JSON.stringify(content)) > MAX_SAVED_TEXT_BYTES
	) {
		content.splice(0, content.length, {
			type: "text",
			text: `${first.text.slice(0, 256).replace(/[\uD800-\uDBFF]$/, "")}\n[Trace output truncated]`,
		});
	} else if (content.length === result.content.length) return saved;
	if (trace.emittedImages) {
		saved.emittedImages = trace.emittedImages.map(
			({ contentIndex, imageIndex }, index) => {
				const before = result.content.slice(0, contentIndex - index);
				const kept = before.filter((item) => item.type === "text").length;
				return {
					contentIndex: index + Math.min(kept, content.length),
					imageIndex,
				};
			},
		);
	}
	saved.result = { ...saved.result, content };
	saved.preview = true;
	return saved;
}

export class CodeModeTraceStore {
	private readonly traces = new Map<string, RuntimeToolTrace[]>();
	private readonly droppedCounts = new Map<string, number>();
	private readonly traceImageChars = new WeakMap<RuntimeToolTrace, number>();
	private readonly cellImageChars = new Map<string, number>();

	clear(): void {
		this.traces.clear();
		this.droppedCounts.clear();
		this.cellImageChars.clear();
	}

	hasCell(cellId: string): boolean {
		return this.traces.has(cellId) || this.droppedCounts.has(cellId);
	}

	delete(cellId: string): void {
		this.traces.delete(cellId);
		this.droppedCounts.delete(cellId);
		this.cellImageChars.delete(cellId);
	}

	retained(cellId: string): readonly RuntimeToolTrace[] {
		return this.traces.get(cellId) ?? [];
	}

	start(
		cellId: string,
		id: string,
		name: string,
		input: unknown,
	): RuntimeToolTrace {
		const traces = this.traces.get(cellId) ?? [];
		if (traces.length >= MAX_TRACE_COUNT) {
			const dropped = traces.shift();
			if (dropped) {
				const droppedChars = this.traceImageChars.get(dropped) ?? 0;
				if (droppedChars > 0) {
					this.cellImageChars.set(
						cellId,
						Math.max(0, (this.cellImageChars.get(cellId) ?? 0) - droppedChars),
					);
				}
			}
			this.droppedCounts.set(cellId, (this.droppedCounts.get(cellId) ?? 0) + 1);
		}
		const trace: RuntimeToolTrace = {
			id,
			name,
			input: sanitizeTraceInput(input, MAX_TRACE_INPUT_CHARS),
			status: "running",
			nativeCallIds: [],
		};
		traces.push(trace);
		this.traces.set(cellId, traces);
		return trace;
	}

	captureResult(
		cellId: string,
		current: RuntimeToolTrace,
		result: RuntimeToolResult,
	): RuntimeToolResult {
		const previousChars = this.traceImageChars.get(current) ?? 0;
		const totalChars = this.cellImageChars.get(cellId) ?? 0;
		const otherImageChars = Math.max(0, totalChars - previousChars);
		const bounded = boundRuntimeToolResult(
			result,
			Math.max(0, MAX_TRACE_IMAGE_CHARS - otherImageChars),
		);
		let nextChars = 0;
		for (let i = 0; i < bounded.content.length; i++) {
			const item = bounded.content[i]!;
			if (item.type === "image" && item.data) nextChars += item.data.length;
		}
		this.traceImageChars.set(current, nextChars);
		this.cellImageChars.set(cellId, otherImageChars + nextChars);
		return bounded;
	}

	emitUpdate(cellId: string, context: ToolExecutionContext): void {
		try {
			context.onUpdate?.({
				content: [],
				details: {
					cellId,
					status: "running",
					traces: (this.traces.get(cellId) ?? []).map(cloneTrace),
					...(this.droppedCounts.get(cellId)
						? { droppedTraceCount: this.droppedCounts.get(cellId) }
						: {}),
				},
			});
		} catch {
			// Rendering updates must not change nested tool execution.
		}
	}

	attach(response: RuntimeResponse): RuntimeResponse {
		const traces = this.traces.get(response.cellId)?.map(cloneTrace);
		const droppedTraceCount = this.droppedCounts.get(response.cellId) ?? 0;
		if (response.kind !== "yielded") this.delete(response.cellId);
		return (traces && traces.length > 0) || droppedTraceCount > 0
			? {
					...response,
					...(traces && traces.length > 0 ? { traces } : {}),
					...(droppedTraceCount > 0 ? { droppedTraceCount } : {}),
				}
			: response;
	}
}
