import { DelegateToolExecutor } from "./delegation/tool-executor.ts";
import type { prepareCodeModeToolInput } from "./tool-input.ts";
import { DelegateCellScheduling } from "./delegation/cell-scheduling.ts";
import { DelegateCellResults } from "./delegation/cell-results.ts";
import { CodeModeNestedRenderStore } from "./trace-render-state.js";
import { CodeModeTraceStore } from "./trace-store.js";
import type {
	CodeModeToolDefinition,
	RuntimeResponse,
	ToolExecutionContext,
} from "./types.js";

interface DelegateController {
	cellId?: string | undefined;
	controller: AbortController;
}

export class CodeModeDelegateRuntime {
	private readonly traceRuntimeGeneration = crypto.randomUUID();
	private readonly controllers = new Map<string, DelegateController>();
	private readonly traces = new CodeModeTraceStore();
	private readonly cells = new DelegateCellScheduling();
	private readonly results = new DelegateCellResults();
	private readonly cleanupTimers = new Map<
		string,
		ReturnType<typeof setTimeout>
	>();
	private readonly renderStore: CodeModeNestedRenderStore;
	private readonly executor: DelegateToolExecutor;

	constructor(
		prepareToolInput: typeof prepareCodeModeToolInput,
		renderStore = new CodeModeNestedRenderStore(),
	) {
		this.renderStore = renderStore;
		this.executor = new DelegateToolExecutor(
			prepareToolInput,
			this.cells,
			this.results,
			this.traces,
			renderStore,
			this.traceRuntimeGeneration,
		);
	}

	bindCell(
		cellId: string,
		context: ToolExecutionContext,
		tools?: Map<string, CodeModeToolDefinition>,
	): void {
		this.updateCellContext(cellId, context);
		this.results.bindCell(cellId, context);
		if (tools) this.cells.bindTools(cellId, tools);
	}

	updateCellContext(cellId: string, context: ToolExecutionContext): void {
		this.cells.updateCellContext(cellId, context);
	}

	closeCell(cellId: string): void {
		this.cells.closeCell(cellId);
		const previous = this.cleanupTimers.get(cellId);
		if (previous) clearTimeout(previous);
		if (!this.results.hasCell(cellId) && !this.traces.hasCell(cellId)) {
			this.cleanupTimers.delete(cellId);
			return;
		}
		const timer = setTimeout(() => {
			this.cleanupTimers.delete(cellId);
			this.results.delete(cellId);
			this.traces.delete(cellId);
		}, 1_000);
		timer.unref();
		this.cleanupTimers.set(cellId, timer);
	}

	clear(): void {
		for (const { controller } of this.controllers.values()) controller.abort();
		this.controllers.clear();
		this.cells.clear();
		this.traces.clear();
		this.renderStore.clear();
		this.clearOpaqueResults();
		this.results.clear();
		for (const timer of this.cleanupTimers.values()) clearTimeout(timer);
		this.cleanupTimers.clear();
	}

	clearOpaqueResults(): void {
		for (const cellId of this.results.opaqueCellIds()) this.cancelCell(cellId);
		this.results.clearOpaqueResults();
	}

	cancelCell(cellId: string): void {
		for (const [key, pending] of this.controllers) {
			if (pending.cellId !== cellId) continue;
			this.controllers.delete(key);
			pending.controller.abort();
		}
	}

	async invokeDirect(
		cellId: string,
		requestId: number,
		toolName: string,
		input: unknown,
	): Promise<unknown> {
		const key = controllerKey(cellId, requestId);
		if (this.controllers.has(key))
			throw new Error(`Duplicate code-mode delegate request: ${requestId}`);
		const controller = new AbortController();
		this.controllers.set(key, { cellId, controller });
		try {
			return await this.executor.invoke(
				cellId,
				toolName,
				input,
				String(requestId),
				controller,
			);
		} catch (error) {
			this.executor.recordFailure(cellId, toolName, String(requestId), error);
			throw error;
		} finally {
			this.controllers.delete(key);
		}
	}

	notifyDirect(cellId: string, value: string): void {
		this.results.notifyDirect(cellId, value, this.cells.context(cellId));
	}

	attach(response: RuntimeResponse): RuntimeResponse {
		const cleanupTimer = this.cleanupTimers.get(response.cellId);
		if (cleanupTimer) clearTimeout(cleanupTimer);
		this.cleanupTimers.delete(response.cellId);
		return this.results.attach(response, this.traces);
	}
}

function controllerKey(cellId: string, requestId: number): string {
	return `${cellId}:${requestId}`;
}
