import type { CodeModeHostDelegation } from "./host-delegation.js";
import {
	observeYield,
	operationAbort,
	throwIfAborted,
} from "./host-operation.js";
import {
	isMissingRuntimeOutcome,
	parseRuntimeResponse,
	runtimeOutcome,
} from "./host-protocol.js";
import type { CodeModeHostSession } from "./host-session.js";
import type { RuntimeResponse, ToolExecutionContext } from "./types.js";

export class CodeModeHostCellOperations {
	private readonly session: CodeModeHostSession;
	private readonly delegation: CodeModeHostDelegation;

	constructor(
		session: CodeModeHostSession,
		delegation: CodeModeHostDelegation,
	) {
		this.session = session;
		this.delegation = delegation;
	}

	async wait(
		cellId: string,
		yieldTimeMs: number,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		return this.attachResponse(
			await this.waitRaw(cellId, yieldTimeMs, context, signal),
		);
	}

	async waitRaw(
		cellId: string,
		yieldTimeMs: number,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		return this.runRaw(
			cellId,
			context,
			signal,
			{
				method: "session/wait",
				sessionId: this.session.id,
				request: { cell_id: cellId, yield_time_ms: yieldTimeMs },
			},
			"Code-mode host returned an invalid wait outcome",
		);
	}

	async terminate(
		cellId: string,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse> {
		if (!this.session.running) {
			return {
				kind: "terminated",
				cellId,
				contentItems: [],
				missingCell: true,
			};
		}
		return this.attachResponse(
			await this.runRaw(
				cellId,
				context,
				signal,
				{
					method: "session/terminate",
					sessionId: this.session.id,
					cellId,
				},
				"Code-mode host returned an invalid termination outcome",
			),
		);
	}

	private attachResponse(response: RuntimeResponse): RuntimeResponse {
		const { missingCell, ...raw } = response;
		return {
			...this.delegation.attach(raw),
			...(missingCell ? { missingCell: true as const } : {}),
		};
	}

	private async runRaw(
		cellId: string,
		context: ToolExecutionContext,
		signal: AbortSignal | undefined,
		request: Record<string, unknown>,
		invalidOutcomeMessage: string,
	): Promise<RuntimeResponse> {
		throwIfAborted(signal);
		await this.session.start();
		throwIfAborted(signal);
		this.delegation.updateCellContext(cellId, context);
		const id = this.session.nextRequestId();
		const abort = operationAbort(this.session, id);
		signal?.addEventListener("abort", abort, { once: true });
		try {
			const pending = this.session.requestWithId(id, request);
			const value =
				request["method"] === "session/wait"
					? await pending.finally(
							observeYield(this.session, id, context.piToolScope?.yieldSignal),
						)
					: await pending;
			const wrapped = runtimeOutcome(value);
			if (!wrapped) throw new Error(invalidOutcomeMessage);
			return {
				...parseRuntimeResponse(wrapped),
				...(isMissingRuntimeOutcome(value)
					? { missingCell: true as const }
					: {}),
			};
		} finally {
			signal?.removeEventListener("abort", abort);
		}
	}
}
