import { formatCellDiagnostic } from "../../shared/cell-diagnostic.ts";
import {
	LoadedNotebook,
	type NotebookFiles,
} from "../../shared/notebook-session.ts";
import { notebookFiles } from "../../notebook/files.ts";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Runtime } from "psychoscript";
import { CodeModeDelegateRuntime } from "../code-mode/delegate-runtime.ts";
import {
	DEFAULT_EXEC_YIELD_MS,
	parseExecSource,
} from "../code-mode/exec-contract.ts";
import { RuntimeCell } from "../code-mode/runtime-cell.ts";
import { executionSessionIdentity } from "../code-mode/session-identity.ts";
import { directToolYieldTime } from "../code-mode/tool-source.ts";
import type { CodeModeNestedRenderStore } from "../code-mode/trace-render-state.ts";
import type {
	CodeModeToolDefinition,
	RuntimeResponse,
	ToolExecutionContext,
} from "../code-mode/types.ts";
import type {
	CodeModeClientOptions,
	CodeModeExecutionClient,
} from "../execution/runtime.ts";
import type { VmBindingInventory } from "../vm-mode/binding-inventory.ts";
import { vmHeapMiB } from "../vm-mode/limits.ts";
import { VmStore } from "../vm-mode/store.ts";
import {
	buildToolCatalog,
	createCellSlot,
	createPsychoscriptRuntime,
	ensurePsychoscriptWarmup,
	type PsychoscriptCellSlot,
	type PsychoscriptToolCatalog,
} from "./host-globals.ts";
import { DiskSessionStore } from "./session-store.ts";

interface Execution {
	slot: PsychoscriptCellSlot;
	done: Promise<void>;
	stopping?: Promise<void>;
}

const STALL =
	"Your script stalled and was stopped. Earlier changes may remain.";
const CANCELLED = "Execution was cancelled.";
const TERMINATED = "Cell terminated.";
const AUTO_TRIM_MIN_BYTES = 64 * 1024;
const AUTO_TRIM_IDLE_CELLS = 2;

/**
 * In-process confined Psychoscript Code client.
 * Uses `runtime.experimental.session` for persistent conversation bindings,
 * cooperative event-loop slicing for sub-millisecond stall/abort recovery, and
 * `DiskSessionStore` + `session.trim()` to spill cold large bindings out of RAM.
 */
export class PsychoscriptCodeClient implements CodeModeExecutionClient {
	private readonly delegate: CodeModeDelegateRuntime;
	private readonly sessionStore = new VmStore();
	private readonly projectStore = new VmStore();
	private store = this.sessionStore;
	private readonly slots = new Map<string, PsychoscriptCellSlot>();
	private readonly commandOutputs = new Map<string, boolean>();
	private readonly runtime: Runtime.Runtime;
	private readonly agentDir: string;
	private readonly usesNotebook: CodeModeClientOptions["usesNotebook"];
	private readonly residentBudgetBytes: number;
	private session: Runtime.Session | undefined;
	private notebook: LoadedNotebook | undefined;
	private diskStore: DiskSessionStore | undefined;
	private active: Execution | undefined;
	private readonly pendingExecutions = new Map<string, Execution>();
	private identity: string | undefined;
	private usedAllTools = false;
	private trimming: Promise<void> = Promise.resolve();
	private closing: Promise<void> | undefined;
	private switching: Promise<void> = Promise.resolve();
	private cachedToolsRef: CodeModeToolDefinition[] | undefined;
	private cachedCatalog: PsychoscriptToolCatalog = buildToolCatalog([]);

	constructor(
		options: CodeModeClientOptions,
		renderStore?: CodeModeNestedRenderStore,
	) {
		this.agentDir = options.agentDir;
		this.usesNotebook = options.usesNotebook;
		this.residentBudgetBytes = vmHeapMiB(options.maxHeapMiB) * 1024 * 1024;
		this.delegate = new CodeModeDelegateRuntime(
			options.prepareToolInput,
			renderStore,
		);
		this.runtime = createPsychoscriptRuntime(
			{
				slots: this.slots,
				delegate: this.delegate,
				currentStore: () => this.store,
				currentTools: () => this.cachedCatalog,
			},
			{ typescript: true, commandOutputs: this.commandOutputs },
		);
		void ensurePsychoscriptWarmup().catch(() => undefined);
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
		if (this.active) {
			throw new Error(
				"An exec cell is still running; wait for it or terminate it",
			);
		}
		const files = this.projectNotebook(context);
		this.store = files ? this.projectStore : this.sessionStore;
		if (/^\/\/\s*@exec:\s*\{\s*"reset"\s*:\s*true\s*\}$/.test(source.trim())) {
			return this.restart();
		}
		const parsed = parseExecSource(source);
		const catalog = this.getToolCatalog(tools);
		const cell = new RuntimeCell({
			id: `psy-${randomUUID()}`,
			source: parsed.code,
			context,
			maxOutputTokens: parsed.maxOutputTokens ?? 10_000,
		});
		cell.context = {
			...context,
			setBlocked: (id, blocked) => cell.setBlocked(id, blocked),
		};
		const slot = createCellSlot(cell, catalog);
		this.slots.set(cell.id, slot);
		const execution: Execution = {
			slot,
			done: Promise.resolve(),
		};
		this.active = execution;
		this.pendingExecutions.set(cell.id, execution);
		this.delegate.bindCell(
			cell.id,
			cell.context,
			new Map(tools.map((tool) => [tool.name, tool])),
		);
		execution.done = this.run(execution, files);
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
		const execution = this.pendingExecutions.get(id);
		if (!execution) {
			return {
				kind: "result",
				cellId: id,
				contentItems: [],
				missingCell: true,
			};
		}
		execution.slot.cell.context = {
			...context,
			setBlocked: (key, blocked) =>
				execution.slot.cell.setBlocked(key, blocked),
		};
		this.delegate.updateCellContext(id, execution.slot.cell.context);
		return this.observeWithAbort(execution, yieldTimeMs, signal);
	}

	async terminate(
		id: string,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		return this.withConversation(context, signal, async () => {
			const execution = this.pendingExecutions.get(id);
			if (!execution) {
				return {
					kind: "terminated",
					cellId: id,
					contentItems: [],
					missingCell: true,
				};
			}
			await this.stop(execution, TERMINATED);
			return this.response(execution, "terminated");
		});
	}

	clearOpaqueResults(): void {
		this.delegate.clearOpaqueResults();
	}

	async bindingInventory(
		context: ToolExecutionContext,
	): Promise<VmBindingInventory> {
		const signal = context.extensionContext?.signal;
		return this.withConversation(context, signal, async () => {
			await this.trimming;
			if (!this.session) return { kind: "bindings", names: [], warn: false };
			let residentBytes = this.residentSizeBytes(this.session);
			if (
				!this.active &&
				this.diskStore &&
				residentBytes >= this.residentBudgetBytes * 0.5
			) {
				await this.runSerializedTrim(this.session, { all: true });
				residentBytes = this.session ? this.residentSizeBytes(this.session) : 0;
			}
			const listed = this.notebook?.names;
			const names = this.session
				? this.session
						.bindings()
						.filter((b) => b.name !== "globalThis" && !listed?.has(b.name))
						.map((b) => (b.loaded ? b.name : `${b.name} (disk)`))
				: [];
			const warn = residentBytes >= this.residentBudgetBytes * 0.85;
			return { kind: "bindings", names, warn };
		});
	}

	private residentSizeBytes(session: Runtime.Session): number {
		let total = 0;
		for (const b of session.bindings()) {
			if (b.loaded && b.name !== "globalThis") total += b.sizeHint;
		}
		return total;
	}

	private async runSerializedTrim(
		session: Runtime.Session,
		opts: { idleCells?: number; minBytes?: number; all?: boolean },
	): Promise<void> {
		const task = this.trimming.then(async () => {
			if (this.session !== session || this.closing || this.active) return;
			await session.trim(opts).catch(() => undefined);
		});
		this.trimming = task.then(
			() => undefined,
			() => undefined,
		);
		await task;
	}

	async shutdown(): Promise<void> {
		if (!this.closing) {
			this.closing = this.switching
				.then(async () => {
					if (this.active) {
						await this.stop(this.active, TERMINATED);
					}
					await this.drop();
				})
				.finally(() => {
					this.delegate.clear();
					this.slots.clear();
					this.identity = undefined;
				});
		}
		try {
			await this.closing;
		} finally {
			this.closing = undefined;
		}
	}

	private getToolCatalog(
		tools: CodeModeToolDefinition[],
	): PsychoscriptToolCatalog {
		if (this.cachedToolsRef === tools) return this.cachedCatalog;
		this.cachedToolsRef = tools;
		this.cachedCatalog = buildToolCatalog(tools);
		return this.cachedCatalog;
	}

	private ensureSession(): Runtime.Session {
		if (!this.session) {
			const sessionHash = createHash("sha256")
				.update(this.identity ?? "default")
				.digest("hex")
				.slice(0, 16);
			this.diskStore ??= new DiskSessionStore(
				join(this.agentDir, "psychoscript-code", sessionHash, "blobs"),
			);
			this.session = this.runtime.experimental.session({
				store: this.diskStore,
				typescript: true,
			});
		}
		return this.session;
	}

	private async run(
		execution: Execution,
		files: NotebookFiles | undefined,
	): Promise<void> {
		const { slot } = execution;
		const { cell } = slot;
		try {
			await ensurePsychoscriptWarmup();
			await this.trimming;
			cell.controller.signal.throwIfAborted();
			const session = this.ensureSession();
			const notebook = files && (this.notebook ??= new LoadedNotebook());
			const refresh = () =>
				notebook?.refresh(session, this.store, files!, cell.controller.signal);
			const broken = await refresh();
			cell.controller.signal.throwIfAborted();
			if (cell.source.includes("ALL_TOOLS")) this.usedAllTools = true;
			const result = await session.eval(cell.source, {
				runId: cell.id,
				signal: slot.abortController.signal,
				typescript: true,
				...(this.usedAllTools
					? { bindings: { ALL_TOOLS: slot.tools.allToolsJson } }
					: {}),
			});
			if (!result.ok) {
				if (slot.exited || result.error.kind === "Exit") {
					// Clean exit() call; keep emitted output and mark completed.
				} else {
					cell.errorText = formatCellDiagnostic(result.error);
				}
			}
			const problem = broken && !cell.terminated && (await refresh());
			if (problem) cell.emit([{ type: "input_text", text: problem }]);
			if (notebook && this.store.dirty) {
				try {
					await notebook.save(this.store, files!);
					this.store.markClean();
				} catch (error) {
					cell.errorText ??=
						"Stored values were not saved for the project: " +
						(error instanceof Error ? error.message : String(error));
				}
			}
			// Opportunistically spill large cold bindings to disk when idle.
			if (!this.closing && this.session === session) {
				await this.maybeAutoTrim(session);
			}
		} catch (error) {
			if (slot.exited) {
				// Clean exit() via abort.
			} else if (!cell.errorText) {
				cell.errorText = error instanceof Error ? error.message : String(error);
			}
		} finally {
			this.delegate.cancelCell(cell.id);
			cell.markCompleted();
			// Completion frees the execution slot, not the unread result.
			if (this.active === execution) this.active = undefined;
		}
	}

	private projectNotebook(context: ToolExecutionContext) {
		const ctx = context.extensionContext;
		return ctx && this.usesNotebook?.(ctx)
			? notebookFiles(context.cwd)
			: undefined;
	}

	private async maybeAutoTrim(session: Runtime.Session): Promise<void> {
		const bindings = session.bindings();
		let hasLargeLoaded = false;
		for (let i = 0; i < bindings.length; i++) {
			const b = bindings[i]!;
			if (
				b.loaded &&
				b.name !== "globalThis" &&
				b.sizeHint >= AUTO_TRIM_MIN_BYTES
			) {
				hasLargeLoaded = true;
				break;
			}
		}
		if (!hasLargeLoaded) return;
		const task = this.trimming.then(async () => {
			if (this.session !== session || this.closing) return;
			await session
				.trim({
					idleCells: AUTO_TRIM_IDLE_CELLS,
					minBytes: AUTO_TRIM_MIN_BYTES,
				})
				.catch(() => undefined);
		});
		this.trimming = task.then(
			() => undefined,
			() => undefined,
		);
		await task;
	}

	private async withConversation<T>(
		context: ToolExecutionContext,
		signal: AbortSignal | undefined,
		action: () => T | Promise<T>,
	): Promise<T> {
		for (;;) {
			signal?.throwIfAborted();
			if (this.closing) throw new Error("Execution is shutting down");
			const transition = this.switching;
			await transition;
			signal?.throwIfAborted();
			if (this.closing) throw new Error("Execution is shutting down");
			if (transition !== this.switching) continue;
			this.bindContext(context);
			if (transition === this.switching) return action();
		}
	}

	private bindContext(context: ToolExecutionContext): void {
		if (!context.extensionContext) {
			throw new Error("Execution needs a session");
		}
		const identity = JSON.stringify([
			context.cwd,
			executionSessionIdentity(context.extensionContext),
		]);
		if (this.identity === identity) return;
		if (this.active) {
			throw new Error("The session changed; terminate the running exec first");
		}
		this.switching = this.drop().then(() => {
			this.delegate.clear();
		});
		this.identity = identity;
	}

	private async drop(): Promise<void> {
		await this.trimming;
		this.sessionStore.clear();
		this.projectStore.clear();
		this.commandOutputs.clear();
		this.usedAllTools = false;
		this.pendingExecutions.clear();
		this.slots.clear();
		this.session = undefined;
		this.notebook = undefined;
		const store = this.diskStore;
		this.diskStore = undefined;
		await store?.clear().catch(() => undefined);
	}

	private async restart(): Promise<RuntimeResponse> {
		await this.trimming;
		const storedKeysSummary = this.store.describeRetainedKeys();
		this.commandOutputs.clear();
		this.usedAllTools = false;
		this.session = undefined;
		this.notebook = undefined;
		const store = this.diskStore;
		this.diskStore = undefined;
		await store?.clear().catch(() => undefined);
		return {
			kind: "result",
			cellId: `psy-${randomUUID()}`,
			vmReset: true,
			contentItems: [
				{
					type: "input_text",
					text: `Reset. All bindings cleared. ${storedKeysSummary}`,
				},
			],
		};
	}

	private async stop(execution: Execution, reason: string): Promise<void> {
		if (execution.slot.cell.isCompleted() && execution.stopping) return;
		execution.stopping ??= (async () => {
			execution.slot.cell.terminated = true;
			execution.slot.cell.controller.abort();
			execution.slot.abortController.abort();
			this.delegate.cancelCell(execution.slot.cell.id);
			await execution.done;
			if (!execution.slot.exited) {
				execution.slot.cell.errorText = reason;
			}
		})();
		await execution.stopping;
	}

	private async observeWithAbort(
		execution: Execution,
		ms: number,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		const abort = () => {
			void this.stop(execution, CANCELLED);
		};
		if (signal?.aborted) abort();
		else signal?.addEventListener("abort", abort, { once: true });
		try {
			return await this.observe(execution, ms, signal);
		} catch (error) {
			if (execution.stopping) await execution.stopping;
			this.pendingExecutions.delete(execution.slot.cell.id);
			this.slots.delete(execution.slot.cell.id);
			this.delegate.closeCell(execution.slot.cell.id);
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
		const kind = await execution.slot.cell.observe(ms, signal);
		if (kind === "yielded" && execution.slot.inflight === 0) {
			await this.stop(execution, STALL);
			return this.response(execution, "result");
		}
		return this.response(execution, kind);
	}

	private response(
		execution: Execution,
		kind: RuntimeResponse["kind"],
	): RuntimeResponse {
		const cell = execution.slot.cell;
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
			this.pendingExecutions.delete(cell.id);
			this.slots.delete(cell.id);
			this.delegate.closeCell(cell.id);
		}
		return attached;
	}
}
