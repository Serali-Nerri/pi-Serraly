import { randomBytes, randomUUID } from "node:crypto";
import { fromBytes, toBytes, type Runtime, type Snapshot } from "psychoscript";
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
	NotebookControlRequest,
	NotebookControlResult,
	RuntimeResponse,
	ToolExecutionContext,
} from "../code-mode/types.ts";
import type {
	CodeModeExecutionClient,
	NotebookClientOptions,
} from "../execution/runtime.ts";
import { VmStore } from "../vm-mode/store.ts";
import {
	buildToolCatalog,
	createCellSlot,
	createPsychoscriptRuntime,
	ensurePsychoscriptWarmup,
	formatDiagnosticError,
	type PsychoscriptCellSlot,
	type PsychoscriptToolCatalog,
} from "./host-globals.ts";
import {
	matchGlob,
	PsychoscriptNotebookStorage,
	type NotebookMeta,
} from "./session-store.ts";

interface Execution {
	slot: PsychoscriptCellSlot;
	isolated: boolean;
	done: Promise<void>;
	stopping?: Promise<void>;
}

const STALL =
	"Psychoscript Notebook stopped a stalled cell. Earlier mutations may remain.";
const CANCELLED = "Psychoscript Notebook cell was cancelled.";
const TERMINATED = "Psychoscript Notebook cell terminated.";
const AUTO_TRIM_MIN_BYTES = 64 * 1024;
const AUTO_TRIM_IDLE_CELLS = 2;
const CHECKPOINT_TRIM_MIN_BYTES = 32 * 1024;
const CANDIDATE_PREFIX = "candidate-";
const VALID_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function namedSnapshot(
	session: Runtime.Session,
	usedAllTools: boolean,
): Uint8Array {
	const snapshot = session.save();
	return toBytes({
		...snapshot,
		header: { ...snapshot.header, metadata: { usedAllTools } },
	});
}

/**
 * Full-featured Psychoscript Notebook client using every experimental session API:
 * - Erasable TypeScript (`typescript: true`) with persistent bindings, closures, classes, TypedArrays
 * - Cooperative concurrent cells (`runId`-routed host globals)
 * - Durable checkpoints (`session.save()` + `toBytes()` / `runtime.experimental.restore()`)
 * - Automatic cold-binding offloading to `DiskSessionStore` (`session.trim()` / `session.unload()`)
 * - Isolated cells (`// @exec: {"isolated": true}`) forked from checkpoint snapshots -> `candidate-*`
 * - Named profiles (`save`/`load`/`list`), `pin`/`unpin`, `release`/`prune`, `restart`, `reset`, `status`, `diagnostics`
 */
export class PsychoscriptNotebookClient implements CodeModeExecutionClient {
	private readonly delegate: CodeModeDelegateRuntime;
	private readonly store = new VmStore();
	private readonly slots = new Map<string, PsychoscriptCellSlot>();
	private readonly pendingExecutions = new Map<string, Execution>();
	private readonly commandOutputs = new Map<string, boolean>();
	private readonly runtime: Runtime.Runtime;
	private readonly agentDir: string;
	private readonly profile?: string | undefined;

	private storage: PsychoscriptNotebookStorage | undefined;
	private sessionKey: string | undefined;
	private identity: string | undefined;
	private session: Runtime.Session | undefined;
	private initPromise: Promise<Runtime.Session> | undefined;
	private trimming: Promise<void> = Promise.resolve();
	private pinned = new Set<string>();
	private released = new Set<string>();
	private usedAllTools = false;
	private dirty = false;
	private lastCheckpointBytes: Uint8Array | undefined;
	private lastCheckpointStoreKeys: string[] = [];
	private lastRestoredCount = 0;
	private closing: Promise<void> | undefined;
	private switching: Promise<void> = Promise.resolve();
	private cachedToolsRef: CodeModeToolDefinition[] | undefined;
	private cachedCatalog: PsychoscriptToolCatalog = buildToolCatalog([]);

	constructor(
		options: NotebookClientOptions,
		renderStore?: CodeModeNestedRenderStore,
	) {
		this.agentDir = options.agentDir;
		this.profile = options.profile;
		this.delegate = new CodeModeDelegateRuntime(
			() => {},
			options.prepareToolInput,
			renderStore,
		);
		this.runtime = this.createRuntime(this.store);
		void ensurePsychoscriptWarmup().catch(() => undefined);
	}

	private createRuntime(store: VmStore): Runtime.Runtime {
		return createPsychoscriptRuntime(
			{
				slots: this.slots,
				delegate: this.delegate,
				store,
				currentTools: () => this.cachedCatalog,
			},
			{ typescript: true, commandOutputs: this.commandOutputs },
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
		const parsed = parseExecSource(source, { allowIsolated: true });
		const catalog = this.getToolCatalog(tools);
		const cell = new RuntimeCell({
			id: `psynb-${randomUUID()}`,
			source: parsed.code,
			context,
			maxOutputTokens: parsed.maxOutputTokens ?? 10_000,
		});
		cell.context = {
			...context,
			setBlocked: (id, blocked) => cell.setBlocked(id, blocked),
		};
		const slot = createCellSlot(cell, catalog, this.commandOutputs);
		this.slots.set(cell.id, slot);
		const execution: Execution = {
			slot,
			isolated: parsed.isolated,
			done: Promise.resolve(),
		};
		this.pendingExecutions.set(cell.id, execution);
		this.delegate.bindCell(
			cell.id,
			cell.context,
			new Map(tools.map((tool) => [tool.name, tool])),
		);
		execution.done = parsed.isolated
			? this.runIsolated(execution)
			: this.runLive(execution);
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

	async checkpoint(): Promise<void> {
		await this.switching;
		await this.trimming;
		if (this.closing || !this.storage || !this.sessionKey || !this.session) {
			return;
		}
		// Never call session.suspend() on a live running cell; skip cleanly if busy.
		if (this.hasLiveCells()) return;
		await this.saveDurableCheckpoint();
	}

	async controlNotebook(
		request: NotebookControlRequest,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<NotebookControlResult> {
		return this.withConversation(context, signal, async () => {
			switch (request.action) {
				case "list":
					return this.handleList(request.query);
				case "reset":
					await ensurePsychoscriptWarmup();
					return this.handleReset();
				case "load":
					await ensurePsychoscriptWarmup();
					return this.handleLoad(request.name);
				case "restart":
					return this.handleRestart();
			}
			await this.ensureInitialized();
			switch (request.action) {
				case "status":
					return this.handleStatus(request.query);
				case "diagnostics":
					return this.handleDiagnostics();
				case "checkpoint":
					return this.handleCheckpoint();
				case "save":
					return this.handleSave(request.name);
				case "pin":
					return this.handlePin(
						request.names,
						request.hook,
						request.checkpoint,
					);
				case "unpin":
					return this.handleUnpin(request.names);
				case "release":
					return this.handleRelease(request.names);
				case "prune":
					return this.handlePrune(request.query);
			}
		});
	}

	clearOpaqueResults(): void {
		this.delegate.clearOpaqueResults();
	}

	async shutdown(): Promise<void> {
		if (!this.closing) {
			this.closing = this.switching
				.then(async () => {
					const running = [...this.pendingExecutions.values()].filter(
						(ex) => !ex.slot.cell.isCompleted(),
					);
					await Promise.all(running.map((ex) => this.stop(ex, TERMINATED)));
					if (this.dirty && this.session && !this.hasLiveCells()) {
						await this.trimming;
						await this.saveDurableCheckpoint().catch(() => undefined);
					}
					this.session = undefined;
					this.initPromise = undefined;
					this.pendingExecutions.clear();
					this.commandOutputs.clear();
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

	private ensureInitialized(): Promise<Runtime.Session> {
		if (this.session) return Promise.resolve(this.session);
		if (!this.initPromise) {
			const pending = this.initializeSession().finally(() => {
				if (this.initPromise === pending) this.initPromise = undefined;
			});
			this.initPromise = pending;
		}
		return this.initPromise;
	}

	private async initializeSession(): Promise<Runtime.Session> {
		await ensurePsychoscriptWarmup();
		if (this.session) return this.session;
		const storage = this.storage!;
		const options = { store: storage.blobs, typescript: true };
		try {
			const saved = await storage.readCheckpoint(this.sessionKey!);
			if (!saved) {
				this.session = this.runtime.experimental.session(options);
				return this.session;
			}
			const session = this.runtime.experimental.restore(saved.bytes, options);
			this.released = new Set(saved.meta.released);
			this.lastRestoredCount = this.visibleBindings(session).length;
			this.pinned = new Set(saved.meta.pinned);
			this.usedAllTools = saved.meta.usedAllTools === true;
			this.lastCheckpointBytes = saved.bytes;
			this.lastCheckpointStoreKeys = saved.meta.storeKeys;
			this.session = session;
			return session;
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(
				`Cannot restore Psychoscript Notebook checkpoint. Use notebook list and load to replace it, or reset to discard it. Cause: ${reason}`,
				{ cause: error },
			);
		}
	}

	private async runLive(execution: Execution): Promise<void> {
		const { slot } = execution;
		const { cell } = slot;
		let session: Runtime.Session | undefined;
		let before: Map<string, number> | undefined;
		let evalRan = false;
		try {
			session = await this.ensureInitialized();
			await this.trimming;
			cell.controller.signal.throwIfAborted();
			before = new Map<string, number>();
			for (const b of session.bindings()) {
				before.set(b.name, b.lastCell);
			}
			if (cell.source.includes("ALL_TOOLS")) this.usedAllTools = true;
			evalRan = true;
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
					// Clean exit().
				} else {
					cell.errorText = formatDiagnosticError(result.error);
				}
			}
		} catch (error) {
			if (!slot.exited && !cell.errorText) {
				cell.errorText = error instanceof Error ? error.message : String(error);
			}
		} finally {
			if (evalRan && session && before) {
				// Clear released flag for any binding touched/recreated by this cell (including cells ending in exit()).
				for (const b of session.bindings()) {
					if (
						this.released.has(b.name) &&
						b.lastCell !== before.get(b.name) &&
						b.type !== "undefined"
					) {
						this.released.delete(b.name);
					}
				}
				this.dirty = true;
			}
			this.delegate.cancelCell(cell.id);
			cell.markCompleted();
			if (
				evalRan &&
				session &&
				!this.closing &&
				this.session === session &&
				!this.hasOtherLiveCells(cell.id)
			) {
				await this.maybeAutoTrim(session);
			}
		}
	}

	private async runIsolated(execution: Execution): Promise<void> {
		const { slot } = execution;
		const { cell } = slot;
		let isolatedSession: Runtime.Session | undefined;
		let shouldSaveCandidate = false;
		let passAllTools = false;
		try {
			await this.ensureInitialized();
			await this.trimming;
			cell.controller.signal.throwIfAborted();
			const storage = this.storage!;
			let baseBytes = this.lastCheckpointBytes;
			if (!baseBytes && this.session && !this.hasLiveCells()) {
				const snap = this.session.save();
				baseBytes = toBytes(snap);
			}
			const isolatedRuntime = this.createRuntime(new VmStore());
			isolatedSession = baseBytes
				? isolatedRuntime.experimental.restore(baseBytes, {
						store: storage.blobs,
						typescript: true,
					})
				: isolatedRuntime.experimental.session({
						store: storage.blobs,
						typescript: true,
					});
			passAllTools = this.usedAllTools || cell.source.includes("ALL_TOOLS");
			const result = await isolatedSession.eval(cell.source, {
				runId: cell.id,
				signal: slot.abortController.signal,
				typescript: true,
				...(passAllTools
					? { bindings: { ALL_TOOLS: slot.tools.allToolsJson } }
					: {}),
			});
			if (result.ok || slot.exited || result.error.kind === "Exit") {
				shouldSaveCandidate = true;
			} else {
				cell.errorText = formatDiagnosticError(result.error);
			}
		} catch (error) {
			if (slot.exited) {
				shouldSaveCandidate = true;
			} else if (!cell.errorText) {
				cell.errorText = error instanceof Error ? error.message : String(error);
			}
		} finally {
			if (shouldSaveCandidate && isolatedSession && this.storage) {
				try {
					await isolatedSession
						.trim({ idleCells: 0, minBytes: CHECKPOINT_TRIM_MIN_BYTES })
						.catch(() => undefined);
					const candidateName = `${CANDIDATE_PREFIX}${randomBytes(4).toString("hex")}`;
					const candidateBytes = namedSnapshot(isolatedSession, passAllTools);
					await this.storage.writeCandidate(candidateName, candidateBytes);
					cell.emit([
						{
							type: "input_text",
							text: `[Isolated candidate saved: ${candidateName}. Load with notebook({ action: "load", name: "${candidateName}" }) to replace the live session.]`,
						},
					]);
				} catch (error) {
					cell.errorText ??=
						error instanceof Error ? error.message : String(error);
				}
			}
			this.delegate.cancelCell(cell.id);
			cell.markCompleted();
		}
	}

	private runSerializedTrim<T>(
		session: Runtime.Session,
		action: () => Promise<T>,
		fallback: T,
	): Promise<T> {
		const task = this.trimming.then(async () => {
			if (this.session !== session || this.closing || this.hasLiveCells()) {
				return fallback;
			}
			return action();
		});
		this.trimming = task.then(
			() => undefined,
			() => undefined,
		);
		return task;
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
		await this.runSerializedTrim(
			session,
			() =>
				session
					.trim({
						idleCells: AUTO_TRIM_IDLE_CELLS,
						minBytes: AUTO_TRIM_MIN_BYTES,
					})
					.catch(() => undefined),
			undefined,
		);
	}

	private async saveDurableCheckpoint(): Promise<{
		bytes: number;
		unloaded: number;
		bindings: number;
	}> {
		const session = await this.ensureInitialized();
		const trimResult = await this.runSerializedTrim(
			session,
			() =>
				session.trim({
					idleCells: 1,
					minBytes: CHECKPOINT_TRIM_MIN_BYTES,
				}),
			{ unloaded: [], skipped: [], reloads: 0 },
		);
		const snapshot = session.save();
		const bytes = toBytes(snapshot);
		const storeKeys = [...(snapshot.header.session?.storeKeys ?? [])];
		await this.storage!.writeCheckpoint(
			this.sessionKey!,
			bytes,
			this.buildMeta(storeKeys),
		);
		this.lastCheckpointBytes = bytes;
		this.lastCheckpointStoreKeys = storeKeys;
		this.dirty = false;
		return {
			bytes: bytes.byteLength,
			unloaded: trimResult.unloaded.length,
			bindings: this.visibleBindings(session).length,
		};
	}

	private buildMeta(storeKeys: string[]): NotebookMeta {
		return {
			pinned: [...this.pinned].sort(),
			released: [...this.released].sort(),
			storeKeys,
			...(this.usedAllTools ? { usedAllTools: true } : {}),
			updatedAt: new Date().toISOString(),
		};
	}

	private visibleBindings(session: Runtime.Session): Runtime.SessionBinding[] {
		return session
			.bindings()
			.filter(
				(b) =>
					b.name !== "globalThis" &&
					!(this.released.has(b.name) && b.type === "undefined"),
			);
	}

	private assertIdle(action: string): void {
		if (this.hasLiveCells()) {
			throw new Error(
				`notebook ${action} requires idle cells; wait for or terminate running cells first`,
			);
		}
	}

	private hasAnyActiveCells(): boolean {
		for (const ex of this.pendingExecutions.values()) {
			if (!ex.slot.cell.isCompleted()) return true;
		}
		return false;
	}

	private hasLiveCells(): boolean {
		for (const ex of this.pendingExecutions.values()) {
			if (!ex.isolated && !ex.slot.cell.isCompleted()) return true;
		}
		return false;
	}

	private hasOtherLiveCells(excludeId: string): boolean {
		for (const ex of this.pendingExecutions.values()) {
			if (
				!ex.isolated &&
				ex.slot.cell.id !== excludeId &&
				!ex.slot.cell.isCompleted()
			) {
				return true;
			}
		}
		return false;
	}

	private handleStatus(query?: string): NotebookControlResult {
		const session = this.session!;
		const all = this.visibleBindings(session);
		const filtered = query ? all.filter((b) => matchGlob(query, b.name)) : all;
		const offloaded = all.filter((b) => !b.loaded).length;
		const pinnedCount = all.filter((b) => this.pinned.has(b.name)).length;
		const active = [...this.pendingExecutions.values()]
			.filter((ex) => !ex.slot.cell.isCompleted())
			.map((ex) => ex.slot.cell.id);
		const lines = filtered.map((b) => {
			const tags: string[] = [b.kind, b.type];
			if (b.sizeHint > 0) tags.push(`size=${b.sizeHint}`);
			if (!b.loaded) tags.push("offloaded");
			if (this.pinned.has(b.name)) tags.push("pinned");
			return `- ${b.name} (${tags.join(", ")}): ${b.preview}`;
		});
		const header = `Psychoscript Notebook: ${all.length} bindings (${pinnedCount} pinned, ${offloaded} offloaded to disk)${active.length ? `, ${active.length} active cells` : ""}`;
		const startupStatus =
			all.length === 0
				? "Psychoscript Notebook bindings: none"
				: `Psychoscript Notebook bindings: ${all.map((b) => `${b.name}${!b.loaded ? " [disk]" : ""}${this.pinned.has(b.name) ? " [pin]" : ""}`).join(", ")}`;
		const restoredNotice =
			this.lastRestoredCount > 0
				? `Restored ${this.lastRestoredCount} Psychoscript bindings from checkpoint`
				: undefined;
		this.lastRestoredCount = 0;
		return {
			message: lines.length ? `${header}\n${lines.join("\n")}` : header,
			details: {
				action: "status",
				retainedBindings: all.length,
				pinnedBindings: pinnedCount,
				offloadedBindings: offloaded,
				activeCells: active,
				startupStatus,
				...(restoredNotice ? { startupNotice: restoredNotice } : {}),
			},
		};
	}

	private async handleList(query?: string): Promise<NotebookControlResult> {
		const [profiles, candidates] = await Promise.all([
			this.storage!.listProfiles(),
			this.storage!.listCandidates(),
		]);
		const match = (name: string) => !query || matchGlob(query, name);
		const matchedProfiles = profiles.filter(match);
		const matchedCandidates = candidates.filter(match);
		const lines: string[] = [];
		lines.push(
			matchedProfiles.length
				? `Profiles: ${matchedProfiles.join(", ")}`
				: "Profiles: none",
		);
		lines.push(
			matchedCandidates.length
				? `Candidates: ${matchedCandidates.join(", ")}`
				: "Candidates: none",
		);
		return {
			message: lines.join("\n"),
			details: {
				action: "list",
				profiles: matchedProfiles,
				candidates: matchedCandidates,
			},
		};
	}

	private handleDiagnostics(): NotebookControlResult {
		const bindings = this.session ? this.visibleBindings(this.session) : [];
		const offloaded = bindings.filter((b) => !b.loaded).length;
		const blobStats = this.storage!.blobs.stats();
		const mem = process.memoryUsage();
		const info = {
			runtime: "psychoscript",
			typescript: "erasable",
			bindings: bindings.length,
			residentBindings: bindings.length - offloaded,
			offloadedBindings: offloaded,
			pinned: this.pinned.size,
			dirty: this.dirty,
			checkpointBytes: this.lastCheckpointBytes?.byteLength ?? 0,
			checkpointStoreKeys: this.lastCheckpointStoreKeys.length,
			blobStore: blobStats,
			heapUsedMiB: Math.round((mem.heapUsed / 1048576) * 10) / 10,
			rssMiB: Math.round((mem.rss / 1048576) * 10) / 10,
		};
		return {
			message: `Psychoscript Notebook diagnostics:\n${JSON.stringify(info, null, 2)}`,
			details: { action: "diagnostics", ...info },
		};
	}

	private async handleCheckpoint(): Promise<NotebookControlResult> {
		this.assertIdle("checkpoint");
		const saved = await this.saveDurableCheckpoint();
		return {
			message: `Checkpoint saved (${saved.bindings} bindings, ${saved.bytes} bytes, ${saved.unloaded} groups offloaded to disk).`,
			details: { action: "checkpoint", ...saved },
		};
	}

	private async handleSave(name: string): Promise<NotebookControlResult> {
		this.assertIdle("save");
		if (name.startsWith(CANDIDATE_PREFIX)) {
			throw new Error(
				'Profile names cannot start with "candidate-". Choose another name.',
			);
		}
		const session = this.session!;
		await this.runSerializedTrim(
			session,
			() =>
				session.trim({
					idleCells: 0,
					minBytes: CHECKPOINT_TRIM_MIN_BYTES,
				}),
			undefined,
		);
		const bytes = namedSnapshot(session, this.usedAllTools);
		await this.storage!.writeProfile(name, bytes);
		return {
			message: `Saved Psychoscript profile "${name}" (${this.visibleBindings(session).length} bindings, ${bytes.byteLength} bytes).`,
			details: { action: "save", name, bytes: bytes.byteLength },
		};
	}

	private async handleLoad(name: string): Promise<NotebookControlResult> {
		this.assertIdle("load");
		const isCandidate = name.startsWith(CANDIDATE_PREFIX);
		const bytes = isCandidate
			? await this.storage!.readCandidate(name)
			: await this.storage!.readProfile(name);
		if (!bytes) {
			throw new Error(
				`${isCandidate ? "Candidate" : "Profile"} "${name}" not found`,
			);
		}
		const snapshot = fromBytes(bytes) as Snapshot;
		const session = this.runtime.experimental.restore(snapshot, {
			store: this.storage!.blobs,
			typescript: true,
		});
		const metadata = snapshot.header.metadata;
		const usedAllTools =
			typeof metadata === "object" &&
			metadata !== null &&
			"usedAllTools" in metadata &&
			metadata["usedAllTools"] === true;
		const restoredNames = new Set(
			session
				.bindings()
				.filter((b) => b.name !== "globalThis")
				.map((b) => b.name),
		);
		const pins = this.session
			? this.pinned
			: (await this.storage!.readMeta(this.sessionKey!, "load")).pinned;
		const pinned = [...pins].filter((name) => restoredNames.has(name)).sort();
		const storeKeys = [...(snapshot.header.session?.storeKeys ?? [])];
		await this.storage!.writeCheckpoint(this.sessionKey!, bytes, {
			pinned,
			released: [],
			storeKeys,
			usedAllTools,
			updatedAt: new Date().toISOString(),
		});
		this.session = session;
		this.usedAllTools = usedAllTools;
		this.pinned = new Set(pinned);
		this.released.clear();
		this.lastRestoredCount = 0;
		this.lastCheckpointBytes = bytes;
		this.lastCheckpointStoreKeys = storeKeys;
		this.dirty = false;
		const bindings = restoredNames.size;
		return {
			message: `Loaded ${isCandidate ? "candidate" : "profile"} "${name}" (${bindings} bindings active).`,
			details: {
				action: "load",
				name,
				replaced: true,
				bindings,
			},
		};
	}

	private async handlePin(
		names: string[],
		hook?: string | false,
		checkpoint?: { snapshot: string; restore: string },
	): Promise<NotebookControlResult> {
		this.assertIdle("pin");
		if (hook !== undefined || checkpoint !== undefined) {
			throw new Error(
				"Psychoscript Notebook does not support pin hooks or custom checkpoint helpers; supported bindings snapshot automatically.",
			);
		}
		const existing = new Set(
			this.visibleBindings(this.session!).map((b) => b.name),
		);
		const missing = names.filter((n) => !existing.has(n));
		if (missing.length) {
			throw new Error(`Cannot pin unknown bindings: ${missing.join(", ")}`);
		}
		for (const name of names) this.pinned.add(name);
		await this.saveDurableCheckpoint();
		return {
			message: `Pinned: ${names.join(", ")}.`,
			details: { action: "pin", names, pinned: [...this.pinned].sort() },
		};
	}

	private async handleUnpin(names: string[]): Promise<NotebookControlResult> {
		this.assertIdle("unpin");
		for (const name of names) this.pinned.delete(name);
		await this.saveDurableCheckpoint();
		return {
			message: `Unpinned: ${names.join(", ")}.`,
			details: { action: "unpin", names, pinned: [...this.pinned].sort() },
		};
	}

	private async handleRelease(names: string[]): Promise<NotebookControlResult> {
		this.assertIdle("release");
		const pinnedBlocked = names.filter((n) => this.pinned.has(n));
		if (pinnedBlocked.length) {
			throw new Error(
				`Cannot release pinned bindings: ${pinnedBlocked.join(", ")}. Unpin first.`,
			);
		}
		const releasedNow = await this.releaseBindings(names);
		return {
			message: releasedNow.length
				? `Released: ${releasedNow.join(", ")}.`
				: "No matching bindings to release.",
			details: { action: "release", released: releasedNow },
		};
	}

	private async handlePrune(query: string): Promise<NotebookControlResult> {
		this.assertIdle("prune");
		const targets = this.visibleBindings(this.session!)
			.map((b) => b.name)
			.filter((name) => !this.pinned.has(name) && matchGlob(query, name));
		const releasedNow = await this.releaseBindings(targets);
		return {
			message: releasedNow.length
				? `Pruned ${releasedNow.length} bindings: ${releasedNow.join(", ")}.`
				: `No unpinned bindings matched "${query}".`,
			details: { action: "prune", query, released: releasedNow },
		};
	}

	private async releaseBindings(names: string[]): Promise<string[]> {
		const session = this.session!;
		const existing = new Set(this.visibleBindings(session).map((b) => b.name));
		const targets = names.filter(
			(n) => existing.has(n) && VALID_IDENTIFIER_RE.test(n),
		);
		if (targets.length === 0) return [];
		await this.trimming;
		const clearCode = targets.map((n) => `var ${n} = undefined;`).join("\n");
		await session.eval(clearCode, { typescript: true });
		for (const name of targets) this.released.add(name);
		await this.runSerializedTrim(
			session,
			() => session.unload(targets).catch(() => undefined),
			undefined,
		);
		this.dirty = true;
		await this.saveDurableCheckpoint();
		return targets;
	}

	private async handleRestart(): Promise<NotebookControlResult> {
		this.assertIdle("restart");
		await this.trimming;
		this.clearSessionState();
		await this.ensureInitialized();
		if (this.lastCheckpointBytes) {
			const count = this.lastRestoredCount;
			this.lastRestoredCount = 0;
			return {
				message: `Restarted Psychoscript Notebook from last checkpoint (${count} bindings restored).`,
				details: { action: "restart", bindings: count },
			};
		}
		return {
			message:
				"Restarted Psychoscript Notebook (no prior checkpoint; fresh session).",
			details: { action: "restart", bindings: 0 },
		};
	}

	private clearSessionState(): void {
		this.session = undefined;
		this.pinned.clear();
		this.released.clear();
		this.usedAllTools = false;
		this.lastCheckpointBytes = undefined;
		this.lastCheckpointStoreKeys = [];
		this.lastRestoredCount = 0;
		this.dirty = false;
	}

	private async handleReset(): Promise<NotebookControlResult> {
		this.assertIdle("reset");
		await this.trimming;
		const session = this.runtime.experimental.session({
			store: this.storage!.blobs,
			typescript: true,
		});
		await this.storage!.clearSession(this.sessionKey!);
		this.store.clear();
		this.commandOutputs.clear();
		this.clearSessionState();
		this.session = session;
		// Other live sessions can have unloaded bindings not yet in any checkpoint.
		return {
			message:
				"Psychoscript Notebook reset. Session bindings cleared; named profiles preserved.",
			details: { action: "reset", removedBlobs: 0 },
		};
	}

	private async withConversation<T>(
		context: ToolExecutionContext,
		signal: AbortSignal | undefined,
		action: () => T | Promise<T>,
	): Promise<T> {
		for (;;) {
			signal?.throwIfAborted();
			if (this.closing) {
				throw new Error("Psychoscript Notebook is shutting down");
			}
			const transition = this.switching;
			await transition;
			signal?.throwIfAborted();
			if (this.closing) {
				throw new Error("Psychoscript Notebook is shutting down");
			}
			if (transition !== this.switching) continue;
			this.bindContext(context);
			if (transition === this.switching) return action();
		}
	}

	private bindContext(context: ToolExecutionContext): void {
		if (!context.extensionContext) {
			throw new Error(
				"Psychoscript Notebook requires an extension session context",
			);
		}
		const sessionKey = executionSessionIdentity(context.extensionContext);
		const identity = JSON.stringify([
			context.cwd,
			sessionKey,
			this.profile ?? null,
		]);
		if (this.identity === identity) return;
		if (this.hasAnyActiveCells()) {
			throw new Error(
				"Psychoscript Notebook session changed; wait for or terminate running cells first",
			);
		}
		const prevSession = this.session;
		const prevDirty = this.dirty;
		const prevStorage = this.storage;
		const prevSessionKey = this.sessionKey;
		const prevMeta = this.buildMeta(this.lastCheckpointStoreKeys);
		const nextStorage = new PsychoscriptNotebookStorage(
			this.agentDir,
			context.cwd,
			this.profile,
		);
		this.identity = identity;
		this.switching = (async () => {
			await this.trimming;
			if (prevDirty && prevSession && prevStorage && prevSessionKey) {
				try {
					const snap = prevSession.save();
					const bytes = toBytes(snap);
					const keys = [...(snap.header.session?.storeKeys ?? [])];
					await prevStorage.writeCheckpoint(prevSessionKey, bytes, {
						...prevMeta,
						storeKeys: keys,
					});
				} catch {
					// Best-effort checkpoint on session switch.
				}
			}
			this.delegate.clear();
			this.store.clear();
			this.commandOutputs.clear();
			this.pendingExecutions.clear();
			this.slots.clear();
			this.clearSessionState();
			this.initPromise = undefined;
			this.storage = nextStorage;
			this.sessionKey = sessionKey;
		})();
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
