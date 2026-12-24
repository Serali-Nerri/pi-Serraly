import { randomUUID } from "node:crypto";
import { CodeModeDelegateRuntime } from "../code-mode/delegate-runtime.ts";
import {
	formatCodeModeToolContract,
	isCodeModeToolListed,
} from "../code-mode/execution-prompt.ts";
import {
	DEFAULT_EXEC_YIELD_MS,
	parseExecSource,
} from "../code-mode/exec-contract.ts";
import type {
	CodeModeClientOptions,
	CodeModeExecutionClient,
} from "../execution/runtime.ts";
import { directToolYieldTime } from "../code-mode/tool-source.ts";
import { codeModeGlobalName } from "../code-mode/tool-identity.ts";
import type { CodeModeNestedRenderStore } from "../code-mode/trace-render-state.ts";
import type {
	CodeModeToolDefinition,
	RuntimeResponse,
	ToolExecutionContext,
} from "../code-mode/types.ts";
import { RuntimeCell } from "../code-mode/runtime-cell.ts";
import { executionSessionIdentity } from "../code-mode/session-identity.ts";
import type { VmBindingInventory } from "./binding-inventory.ts";
import { VmKernel } from "./kernel.ts";
import { vmHeapMiB } from "./limits.ts";
import { VmMemoryPressure } from "./memory-pressure.ts";
import type { VmTool } from "./protocol.ts";
import { VmStore } from "./store.ts";

interface Execution {
	cell: RuntimeCell;
	kernel?: VmKernel;
	done: Promise<void>;
	stopping?: Promise<void>;
	inflight: number;
}

const STALL =
	"The JavaScript context stopped a stalled script. Conversation bindings dropped. Next exec starts fresh.";
const RESET = "The JavaScript context reset and dropped conversation bindings";

/** One context for the active conversation. Session changes, terminate, stall and memory limits drop it. */
export class VmCodeClient implements CodeModeExecutionClient {
	private readonly delegate: CodeModeDelegateRuntime;
	private readonly heapMiB: number;
	private readonly pressure: VmMemoryPressure;
	private kernel: VmKernel | undefined;
	private active: Execution | undefined;
	private identity: string | undefined;
	private readonly store = new VmStore();
	private closing: Promise<void> | undefined;
	private switching: Promise<void> = Promise.resolve();
	private cachedToolsRef: CodeModeToolDefinition[] | undefined;
	private cachedToolDefs: VmTool[] = [];
	private cachedToolsVersion = 0;

	constructor(
		options: CodeModeClientOptions,
		renderStore?: CodeModeNestedRenderStore,
	) {
		if (
			process.versions["bun"] &&
			!["linux", "darwin", "win32"].includes(process.platform)
		)
			throw new Error(
				"JavaScript execution could not start on this platform. Ask the user to check the runtime configuration.",
			);
		this.heapMiB = vmHeapMiB(options.maxHeapMiB);
		this.pressure = new VmMemoryPressure(this.heapMiB);
		this.delegate = new CodeModeDelegateRuntime(
			options.prepareToolInput,
			renderStore,
		);
	}

	async execute(
		source: string,
		context: ToolExecutionContext,
		signal?: AbortSignal,
		tools: CodeModeToolDefinition[] = [],
	): Promise<RuntimeResponse> {
		return this.withConversation(context, signal, () =>
			this.executeBound(source, context, signal, tools),
		);
	}

	private async executeBound(
		source: string,
		context: ToolExecutionContext,
		signal: AbortSignal | undefined,
		tools: CodeModeToolDefinition[],
	): Promise<RuntimeResponse> {
		if (this.active?.cell.isCompleted()) {
			this.delegate.closeCell(this.active.cell.id);
			this.active = undefined;
		}
		if (this.active)
			throw new Error(
				"An exec cell is still running; wait for it or terminate it",
			);
		if (/^\/\/\s*@exec:\s*\{\s*"reset"\s*:\s*true\s*\}$/.test(source.trim()))
			return this.restart();
		const parsed = parseExecSource(source);
		const cell = new RuntimeCell({
			id: `vm-${randomUUID()}`,
			source: parsed.code,
			context,
			maxOutputTokens: parsed.maxOutputTokens ?? 10000,
		});
		cell.context = {
			...context,
			setBlocked: (id, blocked) => cell.setBlocked(id, blocked),
		};
		const execution: Execution = {
			cell,
			done: Promise.resolve(),
			inflight: 0,
		};
		this.active = execution;
		const { definitions, version } = this.getToolDefinitions(tools);
		this.delegate.bindCell(
			cell.id,
			cell.context,
			new Map(tools.map((tool) => [tool.name, tool])),
		);
		execution.done = this.run(execution, definitions, version);
		return this.observeWithAbort(
			execution,
			directToolYieldTime(parsed.code, tools) ??
				parsed.yieldTimeMs ??
				DEFAULT_EXEC_YIELD_MS,
			signal,
		);
	}

	async wait(
		id: string,
		yieldTimeMs: number,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		return this.withConversation(context, signal, () =>
			this.waitBound(id, yieldTimeMs, context, signal),
		);
	}

	private async waitBound(
		id: string,
		yieldTimeMs: number,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		const execution = this.active?.cell.id === id ? this.active : undefined;
		if (!execution)
			return {
				kind: "result",
				cellId: id,
				contentItems: [],
				missingCell: true,
			};
		execution.cell.context = {
			...context,
			setBlocked: (key, blocked) => execution.cell.setBlocked(key, blocked),
		};
		this.delegate.updateCellContext(id, execution.cell.context);
		return this.observeWithAbort(execution, yieldTimeMs, signal);
	}

	async terminate(
		id: string,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		return this.withConversation(context, signal, async () => {
			const execution = this.active?.cell.id === id ? this.active : undefined;
			if (!execution)
				return {
					kind: "terminated",
					cellId: id,
					contentItems: [],
					missingCell: true,
				};
			await this.stop(execution, RESET);
			return this.response(execution, "terminated");
		});
	}

	clearOpaqueResults(): void {
		this.delegate.clearOpaqueResults();
	}

	sampleHeapUsedBytes(): Promise<number> | undefined {
		if (!this.kernel || this.kernel.failed) return undefined;
		return this.kernel.sampleHeapUsedBytes();
	}

	async bindingInventory(
		context: ToolExecutionContext,
	): Promise<VmBindingInventory> {
		const signal = context.extensionContext?.signal;
		return this.withConversation(context, signal, async () => {
			const kernel = this.kernel;
			if (!kernel || kernel.failed)
				return { kind: "bindings", names: [], warn: false };
			const { names, memoryUsedBytes } = await kernel.bindings();
			signal?.throwIfAborted();
			if (
				kernel === this.kernel &&
				!this.active &&
				!this.closing &&
				this.pressure.shouldRestart(memoryUsedBytes)
			)
				return {
					kind: "reset",
					storedKeysSummary: await this.restartKernel(),
				};
			return {
				kind: "bindings",
				names,
				warn: kernel === this.kernel && this.pressure.observe(memoryUsedBytes),
			};
		});
	}

	async shutdown(): Promise<void> {
		if (!this.closing)
			this.closing = this.switching
				.then(async () => {
					if (this.active && !this.active.cell.isCompleted())
						await this.stop(this.active, RESET);
					await this.drop();
				})
				.finally(() => {
					this.delegate.clear();
					this.identity = undefined;
				});
		try {
			await this.closing;
		} finally {
			this.closing = undefined;
		}
	}

	private getToolDefinitions(tools: CodeModeToolDefinition[]): {
		definitions: VmTool[];
		version: number;
	} {
		if (this.cachedToolsRef === tools) {
			return {
				definitions: this.cachedToolDefs,
				version: this.cachedToolsVersion,
			};
		}
		this.cachedToolsRef = tools;
		this.cachedToolDefs = toolDefinitions(tools);
		this.cachedToolsVersion++;
		return {
			definitions: this.cachedToolDefs,
			version: this.cachedToolsVersion,
		};
	}

	private async run(
		execution: Execution,
		tools: VmTool[],
		toolsVersion: number,
	): Promise<void> {
		const { cell } = execution;
		try {
			this.kernel ??= VmKernel.create(this.heapMiB);
			execution.kernel = this.kernel;
			cell.controller.signal.throwIfAborted();
			const sendStore = !execution.kernel.storeSynced;
			const sendTools = execution.kernel.toolsVersion !== toolsVersion;
			const input = {
				source: cell.source,
				...(sendTools ? { tools } : {}),
				...(sendStore ? { store: this.store.snapshot() } : {}),
			};
			execution.kernel.storeSynced = true;
			execution.kernel.toolsVersion = toolsVersion;
			const outcome = await execution.kernel.execute(input, {
				output: (items) => {
					if (!cell.terminated) cell.emit(items);
				},
				notify: (text) => {
					if (!cell.terminated) this.delegate.notifyDirect(cell.id, text);
				},
				store: (key, json) => {
					// A busy guest may write before it receives cancellation.
					// Fail that kernel rather than reuse a divergent store.
					cell.controller.signal.throwIfAborted();
					this.store.set(key, json);
				},
				cancel: () => {
					this.delegate.cancelCell(cell.id);
				},
				request: async (id, name, value) => {
					cell.controller.signal.throwIfAborted();
					execution.inflight++;
					cell.setBlocked(`vm-${id}`, true);
					try {
						return await this.delegate.invokeDirect(cell.id, id, name, value);
					} finally {
						execution.inflight--;
						cell.setBlocked(`vm-${id}`, false);
					}
				},
			});
			if (execution.kernel.failed)
				throw new Error(
					outcome.error ||
						"VM Code stopped and dropped conversation bindings. The next exec starts fresh",
				);
			cell.errorText = outcome.error;
		} catch (error) {
			if (execution.kernel?.failed) {
				await this.stopKernel();
			}
			cell.errorText ??= error instanceof Error ? error.message : String(error);
		} finally {
			this.delegate.cancelCell(cell.id);
			cell.markCompleted();
		}
	}

	private async withConversation<T>(
		context: ToolExecutionContext,
		signal: AbortSignal | undefined,
		action: () => T | Promise<T>,
	): Promise<T> {
		for (;;) {
			signal?.throwIfAborted();
			if (this.closing) throw new Error("VM Code is shutting down");
			const transition = this.switching;
			await transition;
			signal?.throwIfAborted();
			if (this.closing) throw new Error("VM Code is shutting down");
			if (transition !== this.switching) continue;
			this.bindContext(context);
			// Admit synchronously after checking the live transition. A competing
			// reset can replace it while another caller awaits the old one.
			if (transition === this.switching) return action();
		}
	}

	private bindContext(context: ToolExecutionContext): void {
		if (!context.extensionContext)
			throw new Error("VM Code requires an extension session context");
		const identity = JSON.stringify([
			context.cwd,
			executionSessionIdentity(context.extensionContext),
		]);
		if (this.identity === identity) return;
		if (this.active && !this.active.cell.isCompleted())
			throw new Error(
				"VM Code session changed; terminate the running exec before starting this conversation",
			);
		this.switching = this.drop().then(() => {
			this.delegate.clear();
		});
		this.identity = identity;
	}

	private async drop(): Promise<void> {
		this.store.clear();
		await this.stopKernel();
	}

	private async stopKernel(): Promise<void> {
		const kernel = this.kernel;
		this.kernel = undefined;
		this.pressure.reset();
		await kernel?.stop();
	}

	private async restartKernel(): Promise<string> {
		// Both restart paths keep the bounded conversation store; teardown does not.
		const storedKeysSummary = this.store.describeRetainedKeys();
		this.switching = this.stopKernel();
		await this.switching;
		return storedKeysSummary;
	}

	private async restart(): Promise<RuntimeResponse> {
		const storedKeysSummary = await this.restartKernel();
		return {
			kind: "result",
			cellId: `vm-${randomUUID()}`,
			vmReset: true,
			contentItems: [
				{
					type: "input_text",
					text: `VM reset. All bindings cleared. ${storedKeysSummary}`,
				},
			],
		};
	}

	private stop(execution: Execution, resetReason?: string): Promise<void> {
		execution.stopping ??= this.stopCell(execution, resetReason);
		return execution.stopping;
	}

	private async stopCell(
		execution: Execution,
		resetReason?: string,
	): Promise<void> {
		const { cell, kernel } = execution;
		cell.terminated = true;
		cell.controller.abort();
		this.delegate.cancelCell(cell.id);
		if (resetReason) {
			await this.stopKernel();
			await execution.done;
			cell.errorText = resetReason;
			return;
		}
		if (!kernel || cell.isCompleted()) return;
		// A synchronous loop (including a guest finally block) cannot
		// receive IPC. Bound the grace period without waiting on host tools.
		const timeout = setTimeout(() => void kernel.stop(), 250);
		try {
			kernel.cancel();
			await execution.done;
		} finally {
			clearTimeout(timeout);
		}
	}

	private async observeWithAbort(
		execution: Execution,
		ms: number,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		const abort = () => {
			void this.stop(execution);
		};
		if (signal?.aborted) abort();
		else signal?.addEventListener("abort", abort, { once: true });
		try {
			return await this.observe(execution, ms, signal);
		} catch (error) {
			if (execution.stopping) await execution.stopping;
			if (this.active === execution) this.active = undefined;
			this.delegate.closeCell(execution.cell.id);
			throw error;
		} finally {
			signal?.removeEventListener("abort", abort);
		}
	}

	private async observe(
		execution: Execution,
		ms: number,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		const kind = await execution.cell.observe(ms, signal);
		if (kind === "yielded" && execution.inflight === 0) {
			await this.stop(execution, STALL);
			return this.response(execution, "result");
		}
		return this.response(execution, kind);
	}

	private response(
		execution: Execution,
		kind: RuntimeResponse["kind"],
	): RuntimeResponse {
		const cell = execution.cell;
		const attached = this.delegate.attach({
			kind,
			cellId: cell.id,
			contentItems: cell.takeContent(),
			maxOutputTokens: cell.maxOutputTokens,
			...(kind !== "yielded" && cell.errorText
				? { errorText: cell.errorText }
				: {}),
		});
		if (kind !== "yielded") {
			if (this.active === execution) this.active = undefined;
			this.delegate.closeCell(cell.id);
		}
		return attached;
	}
}

function toolDefinitions(tools: CodeModeToolDefinition[]): VmTool[] {
	return tools.map((tool) => ({
		name: tool.name,
		exposed: codeModeGlobalName(tool.name),
		...(isCodeModeToolListed(tool)
			? { description: formatCodeModeToolContract(tool) }
			: {}),
		...("textOutput" in tool && tool.textOutput
			? { output: tool.textOutput }
			: {}),
	}));
}
