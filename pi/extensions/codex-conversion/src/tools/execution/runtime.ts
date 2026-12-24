import {
	availableExecutionMode,
	type ExecutionMode,
} from "../../adapter/activation/execution-mode.ts";
import {
	DEFAULT_CODEX_CONVERSION_CONFIG,
	type ToolDetailsMode,
} from "../../adapter/activation/config-contract.ts";
import { OpaqueResultState } from "../code-mode/opaque-result-state.ts";
import {
	getAgentDir,
	type ExtensionContext,
	type ToolLoadout,
	type ToolLoadoutChanges,
} from "@earendil-works/pi-coding-agent";
import { codeModeGlobalName } from "../code-mode/tool-identity.ts";
import { groupMcpServerTools } from "../code-mode/mcp-server-tools.ts";
import { CodeModeNestedRenderStore } from "../code-mode/trace-render-state.js";
import { prepareCodeModeToolInput } from "../code-mode/tool-input.ts";
import {
	formatVmBindingInventory,
	type VmBindingInventory,
} from "../vm-mode/binding-inventory.ts";
import {
	isCustomToolDefinition,
	type CodeModeToolDefinition,
	type RuntimeResponse,
	type ToolExecutionContext,
} from "../code-mode/types.js";

export interface OpaqueContextGuard {
	lazy: boolean;
	scope: string;
	owner: string;
	generation: number;
	deliver(response: RuntimeResponse, callId: string): string;
	valid(): Promise<boolean>;
	resolveScope(): Promise<string>;
}

export interface ExecutionClientOptions {
	maxHeapMiB: number;
	agentDir: string;
	/** Whether this project's notebook is loaded into its cells. */
	usesNotebook?(ctx: ExtensionContext): boolean;
}

export interface CodeModeClientOptions extends ExecutionClientOptions {
	prepareToolInput: typeof prepareCodeModeToolInput;
}

export interface CodeModeExecutionClient {
	execute(
		source: string,
		context: ToolExecutionContext,
		signal?: AbortSignal,
		tools?: CodeModeToolDefinition[],
	): Promise<RuntimeResponse>;
	wait(
		cellId: string,
		yieldTimeMs: number,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse>;
	terminate(
		cellId: string,
		context: ToolExecutionContext,
		signal?: AbortSignal,
	): Promise<RuntimeResponse>;
	bindingInventory(context: ToolExecutionContext): Promise<VmBindingInventory>;
	shutdown(): Promise<void>;
	clearOpaqueResults?(): void;
}

export interface CodeModeToolProvider {
	getTools(ctx?: unknown): CodeModeToolDefinition[];
	refreshBeforePrompt?(ctx?: unknown): void;
	prepareLoadout?(loadout: ToolLoadout): ToolLoadoutChanges | undefined;
	documentationPath?: string | undefined;
	isActive?(ctx: unknown): boolean;
	providesRenderers?: boolean | undefined;
	toolDetails?(): ToolDetailsMode;
	executionClientOptions?(ctx: unknown): ExecutionClientOptions;
	opaqueResultScope?(ctx: ExtensionContext): Promise<string>;
	lazyOpaqueResultScope?(): boolean;
	deliverOpaqueResponse?(
		response: RuntimeResponse,
		callId: string,
		scope: string,
		ctx: ExtensionContext,
	): string;
}

export class SharedCodeModeRuntime {
	readonly providers = new Map<object, CodeModeToolProvider>();
	readonly renderStore = new CodeModeNestedRenderStore();
	private clientPromise: Promise<CodeModeExecutionClient> | undefined;
	private clientOptionsKey: string | undefined;
	private clientTransition: Promise<void> = Promise.resolve();
	private customPromptToolsSnapshot: CodeModeToolDefinition[] | undefined;
	private renderToolsCache: CodeModeToolDefinition[] | undefined;
	private renderToolsCacheAt = 0;
	private readonly opaqueResults = new OpaqueResultState(
		(ctx) => this.activeProviders(ctx),
		(ctx) => this.opaqueOwner(ctx),
	);

	opaqueContextGuard(ctx: ExtensionContext): Promise<OpaqueContextGuard> {
		return this.opaqueResults.opaqueContextGuard(ctx);
	}

	deliverOpaqueResponse(
		response: RuntimeResponse,
		callId: string,
		guard?: OpaqueContextGuard,
	): RuntimeResponse {
		return this.opaqueResults.deliverOpaqueResponse(response, callId, guard);
	}

	completedCell(
		cellId: string,
		ctx: ExtensionContext,
	): Promise<RuntimeResponse | undefined> {
		return this.opaqueResults.completedCell(cellId, ctx);
	}

	clearOpaqueResults(): void {
		this.opaqueResults.clear();
		void this.clientPromise?.then(
			(client) => client.clearOpaqueResults?.(),
			() => undefined,
		);
	}

	private opaqueOwner(ctx: ExtensionContext): string {
		const hasOpaque = this.activeProviders(ctx).some((provider) =>
			provider
				.getTools(ctx)
				.some((tool) => "invoke" in tool && tool.opaqueResult),
		);
		return JSON.stringify([
			ctx.sessionManager.getSessionId(),
			ctx.model?.api,
			ctx.model?.provider,
			ctx.model?.id,
			ctx.model?.baseUrl,
			this.executionKind(),
			hasOpaque,
		]);
	}

	addProvider(provider: CodeModeToolProvider): object {
		const id = {};
		this.providers.set(id, provider);
		this.renderToolsCache = undefined;
		return id;
	}

	removeProvider(id: object): void {
		this.providers.delete(id);
		this.renderToolsCache = undefined;
	}

	prepareLoadout(loadout: ToolLoadout): ToolLoadoutChanges {
		this.renderToolsCache = undefined;
		const changes = [...this.providers.values()].map((provider) =>
			provider.prepareLoadout?.(loadout),
		);
		return {
			hiddenDeclarations: changes.flatMap(
				(change) => change?.hiddenDeclarations ?? [],
			),
			descriptions: Object.assign(
				{},
				...changes.map((change) => change?.descriptions),
			),
		};
	}

	activeProviders(ctx?: unknown): CodeModeToolProvider[] {
		return [...this.providers.values()].filter(
			(provider) => !provider.isActive || provider.isActive(ctx),
		);
	}

	collectTools(ctx?: unknown): CodeModeToolDefinition[] {
		const tools = this.collectProviderTools(ctx);
		return this.customPromptToolsSnapshot
			? applyCustomPromptState(tools, this.customPromptToolsSnapshot)
			: tools;
	}

	refreshPromptTools(ctx?: unknown): CodeModeToolDefinition[] {
		const tools = this.collectProviderTools(ctx);
		this.customPromptToolsSnapshot = tools.filter(isCustomToolDefinition);
		return tools;
	}

	resetPromptTools(): void {
		// Capture on the next prompt, after every session/model handler has settled activation.
		this.customPromptToolsSnapshot = undefined;
	}

	refreshBeforePrompt(ctx?: unknown): void {
		this.renderToolsCache = undefined;
		for (const provider of this.activeProviders(ctx)) {
			provider.refreshBeforePrompt?.(ctx);
		}
	}

	collectPromptTools(ctx?: unknown): CodeModeToolDefinition[] {
		if (!this.customPromptToolsSnapshot) return this.refreshPromptTools(ctx);
		const liveProgrammaticTools = this.collectProviderTools(ctx).filter(
			(tool) => !isCustomToolDefinition(tool),
		);
		return [...liveProgrammaticTools, ...this.customPromptToolsSnapshot];
	}

	collectRenderTools(): CodeModeToolDefinition[] {
		const now = performance.now();
		if (this.renderToolsCache && now - this.renderToolsCacheAt < 500) {
			return this.renderToolsCache;
		}
		const tools = collectUniqueTools(
			[...this.providers.values()].filter(
				(provider) => provider.providesRenderers,
			),
		);
		this.renderToolsCache = tools;
		this.renderToolsCacheAt = now;
		return tools;
	}

	toolDetails(): ToolDetailsMode {
		for (const provider of this.providers.values())
			if (provider.toolDetails) return provider.toolDetails();
		return "preview";
	}

	executionKind(): ExecutionMode {
		return availableExecutionMode();
	}

	private runClientTransition<T>(task: () => Promise<T>): Promise<T> {
		const transition = this.clientTransition.then(task, task);
		this.clientTransition = transition.then(
			() => undefined,
			() => undefined,
		);
		return transition;
	}

	private async shutdownClient(): Promise<void> {
		while (this.clientPromise) {
			const pending = this.clientPromise;
			this.clientPromise = undefined;
			this.clientOptionsKey = undefined;
			try {
				await (await pending).shutdown();
			} catch {
				// Startup failure already reached the caller.
			}
		}
	}

	async getClient(ctx?: unknown): Promise<CodeModeExecutionClient> {
		const options = this.activeProviders(ctx)
			.find((provider) => provider.executionClientOptions)
			?.executionClientOptions?.(ctx) ?? {
			maxHeapMiB: DEFAULT_CODEX_CONVERSION_CONFIG.notebook.maxHeapMiB,
			agentDir: getAgentDir(),
		};
		const key = JSON.stringify([options.agentDir, options.maxHeapMiB]);
		if (this.clientPromise && this.clientOptionsKey === key)
			return this.clientPromise;
		return this.runClientTransition(async () => {
			if (this.clientOptionsKey !== key) await this.shutdownClient();
			if (this.clientPromise) return this.clientPromise;
			// Native lazy imports cannot resolve Pi's loader aliases; inject eager validation.
			const clientOptions = {
				...options,
				prepareToolInput: prepareCodeModeToolInput,
			};
			const pending: Promise<CodeModeExecutionClient> =
				this.executionKind() === "vm"
					? import("../vm-mode/client.ts").then(
							({ VmCodeClient }) =>
								new VmCodeClient(clientOptions, this.renderStore),
						)
					: import("../psychoscript-mode/client.ts").then(
							({ PsychoscriptCodeClient }) =>
								new PsychoscriptCodeClient(clientOptions, this.renderStore),
						);
			this.clientPromise = pending;
			this.clientOptionsKey = key;
			void pending.catch(() => {
				if (this.clientPromise !== pending) return;
				this.clientPromise = undefined;
				this.clientOptionsKey = undefined;
			});
			return pending;
		});
	}

	prepare(ctx?: unknown): Promise<void> | undefined {
		if (this.activeProviders(ctx).length === 0) return undefined;
		return this.getClient(ctx).then(() => undefined);
	}

	async bindingStatus(
		ctx: ExtensionContext,
	): Promise<{ content: string; reset: boolean }> {
		const client = await this.getClient(ctx);
		const inventory = await client.bindingInventory({
			cwd: ctx.cwd,
			extensionContext: ctx,
		});
		return {
			content: formatVmBindingInventory(inventory),
			reset: inventory.kind === "reset",
		};
	}

	async shutdownHost(): Promise<void> {
		this.clearOpaqueResults();
		await this.runClientTransition(() => this.shutdownClient());
	}

	private collectProviderTools(ctx?: unknown): CodeModeToolDefinition[] {
		return collectUniqueTools(this.activeProviders(ctx), ctx);
	}
}

function applyCustomPromptState(
	tools: CodeModeToolDefinition[],
	customPromptTools: CodeModeToolDefinition[],
): CodeModeToolDefinition[] {
	const customPromptState = new Map(
		customPromptTools.map((tool) => [tool.name, tool.deferLoading]),
	);
	return tools.map((tool) =>
		isCustomToolDefinition(tool)
			? {
					...tool,
					deferLoading: customPromptState.get(tool.name) ?? true,
				}
			: tool,
	);
}

function collectUniqueTools(
	providers: CodeModeToolProvider[],
	ctx?: unknown,
): CodeModeToolDefinition[] {
	const tools = groupMcpServerTools(
		providers.flatMap((provider) => provider.getTools(ctx)),
	);
	const byName = new Map<string, CodeModeToolDefinition>();
	const unique: CodeModeToolDefinition[] = [];
	for (const tool of tools) {
		const globalName = codeModeGlobalName(tool.name);
		const previous = byName.get(globalName);
		if (previous) {
			if (
				previous.name === tool.name &&
				"sourcePath" in previous &&
				"sourcePath" in tool &&
				previous.sourcePath === tool.sourcePath
			)
				continue;
			if (previous.name !== tool.name) {
				throw new Error(
					`Nested tool names ${previous.name} and ${tool.name} both translate to ${globalName}`,
				);
			}
			throw new Error(`Duplicate code-mode tool: ${tool.name}`);
		}
		byName.set(globalName, tool);
		unique.push(tool);
	}
	return unique;
}
