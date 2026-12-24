// PCC's cells: one confined TypeScript session per conversation (`exec`, `wait`),
// with the project notebook's scripts and values in it while that is on.

import { WAIT_DESCRIPTION } from "../shared/tool-copy.ts";
import {
	EXEC_CODE_DESCRIPTION,
	EXEC_CONSTRAINED_SAMPLING,
} from "../shared/exec-call.ts";
import { execSourceDescription } from "../shared/execution-copy.ts";
import {
	adaptiveWaitMs,
	DEFAULT_EXEC_OUTPUT_TOKENS,
	DEFAULT_EXEC_YIELD_MS,
	DEFAULT_WAIT_MS,
	MAX_EXEC_OUTPUT_TOKENS,
	parseExecSource,
} from "../shared/exec-source.ts";
import {
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	described,
	int,
	type JsonValue,
	obj,
	opt,
	str,
	unknown,
} from "@earendil-works/pi-roam/v1";
import {
	type Agent,
	type ConversationId,
	defineDoc,
	type ToolExecutionApi,
	type WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	defineTool,
	type HarnessTool,
	type OpenHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { Runtime } from "psychoscript";
import { CellOutput } from "./cell-output.ts";
import { formatCellDiagnostic } from "../shared/cell-diagnostic.ts";
import { CellTools, type CellToolSettings } from "./cell-tools.ts";
import {
	type ActiveCell,
	CELL_GLOBALS,
	CELL_OUTPUT_LIMITS,
	cellResult,
	limit,
	waitForCell,
	waitForShell,
	cellRuntime,
} from "./psychoscript-cell.ts";
import { modelsTool } from "../models-tool.ts";
import { LoadedNotebook } from "../shared/notebook-session.ts";
import { notebookFiles } from "../notebook/files.ts";
import { ShellSessions } from "../shell/sessions.ts";
import {
	createDeliverShellExit,
	type DeliverShellExit,
} from "../shell/completion.ts";
import { cellRegistrations } from "../catalog/translation.ts";
import { bindingStatus } from "./binding-status.ts";
import {
	isAutoReasoningSupported,
	isModelInScope,
	type ModelScopeMode,
} from "../model-scope.ts";
import { PsychoscriptStore } from "./psychoscript-store.ts";

const RESET_RE = /^\/\/\s*@exec:\s*\{\s*"reset"\s*:\s*true\s*\}$/;

const CodeStoreDoc = defineDoc<{ entries: Record<string, string> }>({
	kind: "howaboua.pcc.psychoscript-code.store",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	checkpointWhen: () => true,
	initial: () => ({ entries: {} }),
});

type SessionSlot = {
	store: PsychoscriptStore;
	aliases?: Map<string, string>;
	session: Runtime.Session | undefined;
	activeCell: ActiveCell | undefined;
	notebook?: LoadedNotebook;
};

type ConvState = {
	readonly shells: ShellSessions;
	readonly sessionStore: PsychoscriptStore;
	readonly projectStore: PsychoscriptStore;
	stopped: boolean;
	hydrated: boolean;
	persisted: Promise<void>;
	readonly slot: SessionSlot;
	readonly cells: Map<string, ActiveCell>;
	cellSeq: number;
};

export interface PsychoscriptControllerConfig extends CellToolSettings {
	readonly modelScope: ModelScopeMode;
	readonly modelOverrides: Readonly<Record<string, boolean>>;
	readonly notebook: boolean;
}

export interface PsychoscriptController {
	deliverShellExit: DeliverShellExit;
	bindings: ReturnType<typeof bindingStatus>;
	stop(): Promise<void>;
	tools(): HarnessTool[];
}

const OUT_OF_SCOPE_MESSAGE =
	"You can’t run code on this model. The user can allow it under PCC model scope.";

type ProviderLookup = {
	getProviderType: (id: string) => string | undefined;
	isChatGptSignIn: (id: string) => boolean;
	allowAudio: (provider: string, modelId: string) => boolean;
};
async function assertInScope(
	api: ToolExecutionApi,
	context: Context,
	config: PsychoscriptControllerConfig,
	{ getProviderType, isChatGptSignIn, allowAudio }: ProviderLookup,
) {
	const agent = await api.agent(context);
	const model = agent.model
		? api.models.getModel(agent.model.provider, agent.model.modelId)
		: undefined;
	if (
		!isModelInScope(
			model
				? {
						provider: model.provider,
						providerType: getProviderType(model.provider),
						api: model.api,
						id: model.id,
					}
				: agent.model
					? {
							provider: agent.model.provider,
							providerType: getProviderType(agent.model.provider),
							id: agent.model.modelId,
						}
					: undefined,
			config.modelScope,
			config.modelOverrides,
		)
	) {
		throw new Error(OUT_OF_SCOPE_MESSAGE);
	}
	const id = model?.id ?? agent.model?.modelId ?? "";

	return {
		callable: cellRegistrations(
			agent,
			config.presentations,
			!!model &&
				isAutoReasoningSupported(model, isChatGptSignIn(model.provider)),
		),
		allowAudio: !!agent.model && allowAudio(agent.model.provider, id),
	};
}

/** Runs `howaboua.pcc`’s cells. */
export function createPsychoscriptController(
	options: ProviderLookup & {
		getConfig: () => PsychoscriptControllerConfig;
		getHarness: () => OpenHarness | undefined;
		getRuntime: () => WorkerRuntime;
		acquireShell: () => () => void;
	},
): PsychoscriptController {
	let warmed = false;
	const codeStates = new Map<ConversationId, ConvState>();
	const authorize = (api: ToolExecutionApi, context: Context) =>
		assertInScope(api, context, options.getConfig(), options);
	function shells(id: ConversationId): ShellSessions | undefined {
		return codeStates.get(id)?.shells;
	}
	const deliverShellExit = createDeliverShellExit((id, session) =>
		shells(id)?.acknowledge(session),
	);
	const bindings = bindingStatus(
		(id) => codeStates.get(id)?.slot.session?.bindings() ?? [],
		shells,
	);

	const ensureWarm = async () => {
		if (!warmed) {
			await Runtime.warmup();
			warmed = true;
		}
	};

	const getState = (convId: ConversationId): ConvState => {
		let state = codeStates.get(convId);
		if (!state) {
			const sessionStore = new PsychoscriptStore();
			state = {
				shells: new ShellSessions(
					options.getHarness,
					options.getRuntime,
					options.acquireShell,
					deliverShellExit,
				),
				sessionStore,
				projectStore: new PsychoscriptStore(),
				stopped: false,
				hydrated: false,
				persisted: Promise.resolve(),
				slot: {
					session: undefined,
					activeCell: undefined,
					store: sessionStore,
				},
				cells: new Map(),
				cellSeq: 0,
			};
			codeStates.set(convId, state);
		}
		return state;
	};
	const runCell = async (params: {
		callable: Agent["callable"];
		allowAudio: boolean;
		state: ConvState;
		env: ToolExecutionApi["env"] | undefined;
		code: string;
		yieldMs: number;
		maxTokens: number;
		api: ToolExecutionApi;
		context: Context;
	}) => {
		const { state, env, code, yieldMs, api, context } = params;
		const { slot } = state;
		await ensureWarm();
		if (state.stopped) throw new Error("Execution session closed");
		context.abortSignal?.throwIfAborted();
		if (slot.activeCell)
			throw new Error("A cell is still running; wait for it or stop it first.");
		const open = options.getHarness();
		const store = env ? state.projectStore : state.sessionStore;
		slot.store = store;
		if (!slot.session) {
			slot.aliases = new Map();
			slot.session = cellRuntime(
				true,
				() => slot.store,
				slot.aliases,
				() => slot.activeCell,
			).experimental.session({ typescript: true });
		}
		const session = slot.session;
		// Before the cell is active: loading the file must not reach its tools.
		const notebook = env && (slot.notebook ??= new LoadedNotebook());
		const refresh = (ctx: Context) =>
			notebook?.refresh(
				session,
				store,
				notebookFiles(env!, ctx),
				ctx.abortSignal,
			);
		const broken = await refresh(context);

		const controller = new AbortController();
		const cellId = String(++state.cellSeq);
		const outputs = new CellOutput();
		const cell: ActiveCell = {
			tools: new CellTools(options.getConfig, state.shells, code),
			id: cellId,
			controller,
			outputs,
			done: Promise.resolve(),
			exited: false,
			maxTokens: params.maxTokens,
			waits: 0,
			evaluating: true,
			finished: false,
		};

		cell.tools.leave = () => {
			cell.exited = true;
			controller.abort();
		};
		cell.tools.attach(api, context, params.callable);
		slot.activeCell = cell;
		state.cells.set(cellId, cell);
		if (slot.aliases) cell.tools.pin(slot.aliases);

		const runPromise = (async () => {
			try {
				const evalRes = await session.eval(code, {
					bindings: { ALL_TOOLS: cell.tools.contracts() },
					runId: cellId,
					signal: controller.signal,
					typescript: true,
				});
				if (!evalRes.ok && !cell.exited && evalRes.error.kind !== "Exit") {
					cell.error = formatCellDiagnostic(evalRes.error);
				}
			} catch (error) {
				if (!cell.exited && !controller.signal.aborted) {
					cell.error = error instanceof Error ? error.message : String(error);
				}
			} finally {
				if (controller.signal.aborted && !cell.exited)
					cell.error = "Cell cancelled; side effects may have occurred";
				cell.evaluating = false;
				cell.finished = true;
				if (slot.activeCell === cell) {
					slot.activeCell = undefined;
				}
				if (store.dirty && notebook && env) {
					const revision = store.revision;
					await notebook
						.save(store, notebookFiles(env, BACKGROUND_CONTEXT))
						.then(() => store.markClean(revision))
						.catch((error: unknown) => {
							cell.error ??=
								"Stored values were not saved for the project: " +
								(error instanceof Error ? error.message : String(error));
						});
				} else if (!env && store.dirty && open) {
					// Serialize commits and snapshot at the head of the queue.
					state.persisted = state.persisted
						.then(async () => {
							if (!store.dirty || open.closing || open !== options.getHarness())
								return;
							const conv = await open.durable.conversation(
								api.conversationId,
								BACKGROUND_CONTEXT,
							);
							if (!conv) return;
							const revision = store.revision;
							const entries = store.snapshot();
							await conv.commit(async (tx) => {
								const doc = await tx.doc(CodeStoreDoc, api.conversationId);
								doc.entries = entries;
							}, BACKGROUND_CONTEXT);
							store.markClean(revision);
						})
						.catch(() => {
							cell.error ??=
								"Store changes could not be persisted; side effects may have occurred";
						});
					await state.persisted;
				}
				const problem = broken && (await refresh(BACKGROUND_CONTEXT));
				if (problem) outputs.text(problem);
			}
		})();
		cell.done = runPromise;
		return observe(state, cell, yieldMs, context, params.allowAudio);
	};

	async function observe(
		state: ConvState,
		cell: ActiveCell,
		yieldMs: number,
		context: Context,
		allowAudio: boolean,
		maxTokens?: number,
	) {
		let finished: boolean;
		try {
			finished = await waitForCell(cell, yieldMs, context);
		} catch (error) {
			state.cells.delete(cell.id);
			throw error;
		}
		if (finished) state.cells.delete(cell.id);
		else cell.waits++;
		return cellResult(cell, finished, allowAudio, {
			...limit(maxTokens),
		});
	}

	const buildWaitTool = (): HarnessTool =>
		defineTool({
			name: "wait",
			direct: true,
			callers: ["model"],
			description: WAIT_DESCRIPTION,
			executionMode: "sequential",
			parameters: obj({
				cell_id: str(),
				yield_time_ms: opt(int({ min: 0 })),
				max_tokens: opt(int({ min: 1, max: MAX_EXEC_OUTPUT_TOKENS })),
				terminate: opt(bool()),
			}),
			outputLimits: CELL_OUTPUT_LIMITS,
			structuredOutputSchema: unknown(),
			replay: "unsafe",
			async execute(args, api, context) {
				const { callable, allowAudio } = await assertInScope(
					api,
					context,
					options.getConfig(),
					options,
				);
				const state = getState(api.conversationId);
				const cell = state.cells.get(args.cell_id);
				const yieldMs = args.yield_time_ms ?? DEFAULT_WAIT_MS;
				if (!cell) {
					const { allowShell } = options.getConfig();
					return waitForShell(
						args.cell_id,
						allowShell && !args.terminate ? state.shells : undefined,
						{ yieldMs, ...limit(args.max_tokens) },
						api,
						context,
					);
				}
				cell.tools.attach(api, context, callable);
				if (args.terminate && !cell.finished) cell.controller.abort();
				return observe(
					state,
					cell,
					adaptiveWaitMs(yieldMs, cell.waits),
					context,
					allowAudio,
					args.max_tokens,
				);
			},
		});

	let closing = Promise.resolve();
	return {
		bindings,
		deliverShellExit,
		stop() {
			const draining = [closing];
			for (const state of codeStates.values()) {
				state.stopped = true;
				draining.push(state.shells.close());
				for (const cell of state.cells.values()) cell.controller.abort();
			}
			codeStates.clear();
			bindings.clear();
			closing = Promise.allSettled(draining).then(() => {});
			return closing;
		},
		tools() {
			const execTool = defineTool({
				name: "exec",
				direct: true,
				callers: ["model"],
				description: execSourceDescription(
					"TypeScript",
					"\nGlobals: " +
						CELL_GLOBALS +
						'\nReset bindings: // @exec: {"reset": true} alone; stored values survive',
				),
				parameters: obj({ code: described(str(), EXEC_CODE_DESCRIPTION) }),
				constrainedSampling: EXEC_CONSTRAINED_SAMPLING,
				executionMode: "sequential",
				outputLimits: CELL_OUTPUT_LIMITS,
				structuredOutputSchema: unknown(),
				replay: "unsafe",
				async execute(args, api, context) {
					const config = options.getConfig();
					const { callable, allowAudio } = await assertInScope(
						api,
						context,
						config,
						options,
					);
					const state = getState(api.conversationId);
					const env = config.notebook ? api.env : undefined;
					if (!env && !state.hydrated) {
						const snap = await api.snapshot(
							CodeStoreDoc,
							api.conversationId,
							context,
						);
						if (!state.hydrated && snap?.entries)
							state.sessionStore.hydrate(snap.entries);
						state.hydrated = true;
					}
					const slot = state.slot;
					if (RESET_RE.test(args.code.trim())) {
						const active = slot.activeCell;
						active?.controller.abort();
						state.cells.clear();
						delete slot.aliases;
						delete slot.notebook;
						slot.session = undefined;
						if (active) await active.done;
						bindings.forget(api.conversationId);
						const summary = (
							env ? state.projectStore : state.sessionStore
						).describeRetainedKeys();
						return {
							output: [
								{
									type: "text" as const,
									text: `Reset. All bindings cleared. ${summary}`,
								},
							],
							structuredOutput: { reset: true, summary } as JsonValue,
						};
					}
					if (slot.activeCell && !slot.activeCell.finished) {
						throw new Error(
							"A cell is still running; wait for it or stop it first.",
						);
					}
					const { code, yieldTimeMs, maxOutputTokens } = parseExecSource(
						args.code,
					);
					return runCell({
						allowAudio,
						callable,
						state,
						env,
						code,
						yieldMs: yieldTimeMs ?? DEFAULT_EXEC_YIELD_MS,
						maxTokens: maxOutputTokens ?? DEFAULT_EXEC_OUTPUT_TOKENS,
						api,
						context,
					});
				},
			});

			return [execTool, buildWaitTool(), modelsTool(authorize)];
		},
	};
}
