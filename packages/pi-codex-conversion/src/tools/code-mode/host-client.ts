import {
	DEFAULT_EXEC_OUTPUT_TOKENS,
	DEFAULT_EXEC_YIELD_MS,
	parseExecSource,
} from "./exec-contract.ts";
import { withCommandOutput } from "./command-output.js";
import { withContentOutput } from "./content-output.js";
import { withMissingMcpToolRecovery } from "./mcp-tool-recovery.js";
import { CodeModeHostCellOperations } from "./host-cell-operations.js";
import { CodeModeHostDelegation } from "./host-delegation.js";
import {
	abortError,
	cancelOperation,
	observeYield,
	throwIfAborted,
	toError,
} from "./host-operation.js";
import {
	executionCellId,
	parseRuntimeResponse,
	toWireToolDefinition,
} from "./host-protocol.js";
import { CodeModeHostSession } from "./host-session.js";
import { directToolYieldTime, scopeAllToolsToListed } from "./tool-source.js";
import type { CodeModeNestedRenderStore } from "./trace-render-state.js";
import type {
	CodeModeToolDefinition,
	RuntimeResponse,
	ToolExecutionContext,
} from "./types.js";

type HostClientOptions = {
	binary: string;
	tools: CodeModeToolDefinition[];
	renderStore?: CodeModeNestedRenderStore | undefined;
	shutdownGraceMs?: number | undefined;
};

const wireToolCache = new WeakMap<
	CodeModeToolDefinition[],
	{
		wire: ReturnType<typeof toWireToolDefinition>[];
		map: Map<string, CodeModeToolDefinition>;
	}
>();

function getPreparedTools(tools: CodeModeToolDefinition[]): {
	wire: ReturnType<typeof toWireToolDefinition>[];
	map: Map<string, CodeModeToolDefinition>;
} {
	let cached = wireToolCache.get(tools);
	if (!cached) {
		cached = {
			wire: tools.map(toWireToolDefinition),
			map: new Map(tools.map((tool) => [tool.name, tool])),
		};
		wireToolCache.set(tools, cached);
	}
	return cached;
}

export class CodeModeHostClient {
	private readonly tools: Map<string, CodeModeToolDefinition>;
	private readonly session: CodeModeHostSession;
	private readonly delegation: CodeModeHostDelegation;
	private readonly cells: CodeModeHostCellOperations;

	constructor(options: HostClientOptions) {
		this.tools = new Map(options.tools.map((tool) => [tool.name, tool]));
		let session: CodeModeHostSession;
		this.delegation = new CodeModeHostDelegation(
			(message) => session.send(message),
			options.renderStore,
		);
		session = new CodeModeHostSession({
			binary: options.binary,
			shutdownGraceMs: options.shutdownGraceMs,
			onMessage: (message) => this.delegation.handleMessage(message),
			onFailure: () => this.delegation.clear(),
		});
		this.session = session;
		this.cells = new CodeModeHostCellOperations(session, this.delegation);
	}

	async start(): Promise<void> {
		return this.session.start();
	}

	clearOpaqueResults(): void {
		this.delegation.clearOpaqueResults();
	}

	async execute(
		source: string,
		context: ToolExecutionContext,
		signal?: AbortSignal,
		tools: CodeModeToolDefinition[] = [...this.tools.values()],
	): Promise<RuntimeResponse> {
		throwIfAborted(signal);
		await this.start();
		throwIfAborted(signal);
		const { code, yieldTimeMs, maxOutputTokens } = parseExecSource(source);
		const effectiveYieldTimeMs =
			directToolYieldTime(code, tools) ?? yieldTimeMs ?? DEFAULT_EXEC_YIELD_MS;
		const id = this.session.nextRequestId();
		const initial = this.session.expectInitial(id);
		void initial.catch(() => undefined);
		const preparedTools = getPreparedTools(tools);
		const started = this.session.requestWithId(
			id,
			{
				method: "session/execute",
				sessionId: this.session.id,
				request: {
					tool_call_id: `exec-${id}`,
					enabled_tools: preparedTools.wire,
					source: scopeAllToolsToListed(
						withContentOutput(
							withMissingMcpToolRecovery(withCommandOutput(code, tools), tools),
						),
						tools,
					),
					yield_time_ms: effectiveYieldTimeMs,
					max_output_tokens: maxOutputTokens,
				},
			},
			(value) =>
				this.delegation.bindResponse(value, context, preparedTools.map),
		);
		const stopObserving = observeYield(
			this.session,
			id,
			context.piToolScope?.yieldSignal,
		);
		let cellId: string | undefined;
		const abort = () => {
			if (cellId) {
				cancelOperation(this.session, id);
				void this.terminate(cellId, context).catch(() => undefined);
			} else {
				// Keep the start acknowledgement: cancellation may race cell creation.
				// Once its id arrives, the aborted branch below terminates that cell.
				try {
					this.session.send({ type: "operation/cancel", id });
				} catch {
					// Host teardown also rejects the pending start acknowledgement.
				}
			}
		};
		signal?.addEventListener("abort", abort, { once: true });
		try {
			const startedValue = await started;
			cellId = executionCellId(startedValue);
			if (signal?.aborted) {
				abort();
				throw abortError();
			}
			const result = this.delegation.attach(
				await this.waitForBlockers(
					parseRuntimeResponse(await initial),
					context,
					effectiveYieldTimeMs,
					signal,
				),
			);
			throwIfAborted(signal);
			return {
				...result,
				maxOutputTokens: maxOutputTokens ?? DEFAULT_EXEC_OUTPUT_TOKENS,
			};
		} catch (error) {
			this.session.rejectOperation(id, toError(error));
			throwIfAborted(signal);
			throw error;
		} finally {
			stopObserving();
			signal?.removeEventListener("abort", abort);
		}
	}

	private async waitForBlockers(
		response: RuntimeResponse,
		context: ToolExecutionContext,
		yieldTimeMs: number,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		let current = response;
		const accumulatedItems = [...current.contentItems];
		while (
			current.kind === "yielded" &&
			this.delegation.isBlocked(current.cellId)
		) {
			await this.delegation.waitUntilUnblocked(current.cellId, signal);
			if (context.piToolScope?.yieldSignal.aborted) break;
			current = await this.cells.waitRaw(
				current.cellId,
				yieldTimeMs,
				context,
				signal,
			);
			accumulatedItems.push(...current.contentItems);
		}
		return {
			...current,
			contentItems: accumulatedItems,
		};
	}

	async wait(
		cellId: string,
		yieldTimeMs: number,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		throwIfAborted(signal);
		// Cancelling a host wait only drops its observer, not the running cell.
		// Keep this active through blocker waits as well as the wire operation.
		const abort = () => {
			void this.terminate(cellId, context).catch(() => undefined);
		};
		signal?.addEventListener("abort", abort, { once: true });
		try {
			const finalRaw = await this.waitForBlockers(
				await this.cells.waitRaw(cellId, yieldTimeMs, context, signal),
				context,
				yieldTimeMs,
				signal,
			);
			const { missingCell, ...raw } = finalRaw;
			const result: RuntimeResponse = {
				...this.delegation.attach(raw),
				...(missingCell ? { missingCell: true as const } : {}),
			};
			throwIfAborted(signal);
			return result;
		} finally {
			signal?.removeEventListener("abort", abort);
		}
	}

	async terminate(
		cellId: string,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		return this.cells.terminate(cellId, context, signal);
	}

	async shutdown(): Promise<void> {
		return this.session.shutdown();
	}
}
