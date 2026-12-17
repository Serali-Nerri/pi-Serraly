import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import {
	formatCodeModeToolContract,
	isCodeModeToolListed,
} from "../code-mode/execution-prompt.ts";
import { codeModeGlobalName } from "../code-mode/tool-identity.ts";
import type { CodeModeToolDefinition } from "../code-mode/types.ts";
import type { ExecutionClientOptions } from "../execution/runtime.ts";
import { TsCompiler } from "./compiler.ts";
import { loadTsRuntime, type TsRuntime } from "./runtime.ts";
import {
	resolveTsImports,
	resolveTsRuntimeImport,
	type TsImportOptions,
} from "./imports.ts";
import type { BindingRecipe, PortableState } from "./portable-state.ts";
import { buildTsToolDeclarations } from "./tool-declarations.ts";
import {
	tsGlobalDeclarations,
	type TsWorkerInput,
	type TsWorkerToolsConfig,
} from "./worker-protocol.ts";

const RESERVED_BINDINGS = new Set([
	"tools",
	"text",
	"image",
	"audio",
	"content",
	"generatedImage",
	"notify",
	"store",
	"load",
	"ALL_TOOLS",
	"exit",
]);

/** Session compiler and import authority; resetting the heap does not close the compiler. */
export class TsSessionCompilation {
	private readonly options: ExecutionClientOptions;
	private readonly importOptions: TsImportOptions;
	private readonly liveSourceModules = new Map<string, string>();
	private compiler: TsCompiler | undefined;
	private runtime: TsRuntime | undefined;
	private baselineCache:
		| {
				bindingsRef: Record<string, BindingRecipe>;
				declarations: string;
				imports: string[];
		  }
		| undefined;
	private toolsCache:
		| {
				toolsRef: readonly CodeModeToolDefinition[];
				version: number;
				config: TsWorkerToolsConfig;
		  }
		| undefined;
	private nextToolsVersion = 0;

	constructor(options: ExecutionClientOptions) {
		this.options = options;
		this.importOptions = {
			cwd: process.cwd(),
			agentDir: options.agentDir,
			cacheDir: join(options.agentDir, "ts-imports"),
			sourceModules: this.liveSourceModules,
		};
	}

	get cwd(): string {
		return this.importOptions.cwd;
	}

	beginSession(cwd: string): void {
		this.importOptions.cwd = cwd;
		this.importOptions.sourceDir = join(
			this.importOptions.cacheDir,
			"sessions",
			randomUUID(),
		);
		this.baselineCache = undefined;
	}
	clearSourceModules(): void {
		this.liveSourceModules.clear();
		this.baselineCache = undefined;
	}
	async closeCompiler(): Promise<void> {
		const compiler = this.compiler;
		this.compiler = undefined;
		await compiler?.close();
	}
	async removeSessionSources(): Promise<void> {
		if (this.importOptions.sourceDir)
			await rm(this.importOptions.sourceDir, { recursive: true, force: true });
		delete this.importOptions.sourceDir;
	}
	executionImports(
		isolated: boolean,
		signal: AbortSignal,
		usedImports: Set<string>,
	): TsImportOptions {
		return {
			...this.importOptions,
			...(this.compiler ? { compiler: this.compiler } : {}),
			signal,
			sourceModules: isolated ? new Map() : this.liveSourceModules,
			onNpmImport: (specifier) => usedImports.add(specifier),
		};
	}
	async resolveImport(name: string): Promise<string> {
		return resolveTsRuntimeImport(name, {
			...this.importOptions,
			compiler: await this.requireCompiler(),
		});
	}

	private async baselineInfo(
		compiler: TsCompiler,
		bindings: Record<string, BindingRecipe>,
	): Promise<{ declarations: string; imports: string[] }> {
		if (this.baselineCache?.bindingsRef === bindings) {
			return {
				declarations: this.baselineCache.declarations,
				imports: this.baselineCache.imports,
			};
		}
		const values = Object.values(bindings);
		const declarations = values.length
			? values.map((binding) => binding.declaration).join("\n")
			: "";
		const imports = declarations
			? await this.scanImports(compiler, declarations)
			: [];
		this.baselineCache = { bindingsRef: bindings, declarations, imports };
		return { declarations, imports };
	}

	private getToolsConfig(tools: readonly CodeModeToolDefinition[]): {
		version: number;
		config: TsWorkerToolsConfig;
	} {
		if (this.toolsCache?.toolsRef === tools) {
			return {
				version: this.toolsCache.version,
				config: this.toolsCache.config,
			};
		}
		const version = ++this.nextToolsVersion;
		const config: TsWorkerToolsConfig = {
			toolNames: Object.fromEntries(
				tools.map((tool) => [codeModeGlobalName(tool.name), tool.name]),
			),
			toolMetadata: tools.filter(isCodeModeToolListed).map((tool) => ({
				name: codeModeGlobalName(tool.name),
				description: formatCodeModeToolContract(tool),
			})),
			outputHints: Object.fromEntries(
				tools.flatMap((tool) =>
					"textOutput" in tool && tool.textOutput
						? [[tool.name, tool.textOutput]]
						: [],
				),
			),
		};
		this.toolsCache = { toolsRef: tools, version, config };
		return { version, config };
	}

	async compile(
		source: string,
		start: PortableState,
		isolated: boolean,
		importsOptions: TsImportOptions,
		tools: CodeModeToolDefinition[],
		signal: AbortSignal,
	): Promise<TsWorkerInput> {
		const compiler = await this.requireCompiler(signal);
		importsOptions.compiler = compiler;
		const baseline = await this.baselineInfo(compiler, start.bindings);
		const sourceImports =
			source.includes("import") || source.includes("export")
				? await this.scanImports(compiler, source)
				: [];
		const allSpecifiers =
			baseline.imports.length === 0
				? sourceImports
				: sourceImports.length === 0
					? baseline.imports
					: [...baseline.imports, ...sourceImports];
		const imports = await resolveTsImports(allSpecifiers, importsOptions);
		signal.throwIfAborted();
		const compiled = await compiler
			.compile({
				source,
				mode: isolated ? "isolated" : "live",
				baselineDeclarations: baseline.declarations,
				globalsDeclaration: `${tsGlobalDeclarations(start.bindings)}\n${buildTsToolDeclarations(tools)}`,
				moduleResolutions: imports.moduleResolutions,
			})
			.catch((error) => {
				throw this.compilerFailure(error);
			});
		if (!compiled.ok)
			throw new Error(
				compiled.diagnostics
					.map(
						(diagnostic) =>
							`TS${diagnostic.code}${diagnostic.line ? `:${diagnostic.line}:${diagnostic.column}` : ""} ${diagnostic.message}`,
					)
					.join("\n"),
			);
		signal.throwIfAborted();
		const bindings: Record<string, BindingRecipe> =
			compiled.bindings.length > 0 ? { ...start.bindings } : start.bindings;
		for (const binding of compiled.bindings) {
			if (binding.name.startsWith("__") || RESERVED_BINDINGS.has(binding.name))
				throw new Error(
					`TS binding ${binding.name} is reserved; choose another name`,
				);
			if (Object.hasOwn(start.bindings, binding.name))
				throw new Error(
					`TS binding ${binding.name} already exists; assign to a let binding, or release it before declaring it again`,
				);
			if (
				isolated &&
				(binding.kind === "class" || binding.kind === "namespace")
			)
				throw new Error(
					`${binding.name}: ${binding.kind} bindings cannot transfer from isolated execution; use a normal live cell`,
				);
			bindings[binding.name] = {
				name: binding.name,
				kind: binding.kind,
				declaration: binding.declaration,
				references: binding.freeReferences,
				...(binding.source ? { source: binding.source } : {}),
			};
		}
		for (const imported of compiled.imports)
			if (!imported.typeOnly)
				for (const binding of imported.bindings) {
					if (binding.typeOnly) continue;
					const recipe = bindings[binding.local];
					if (recipe)
						recipe.module = {
							specifier: imported.specifier,
							imported: binding.imported,
							...(imported.attributes
								? { attributes: imported.attributes }
								: {}),
						};
				}
		return {
			...this.workerInput(start, bindings, tools),
			mode: isolated ? "isolated" : "live",
			javascript: compiled.javascript,
		};
	}
	workerInput(
		state: PortableState,
		bindings: Record<string, BindingRecipe>,
		tools: CodeModeToolDefinition[],
	): TsWorkerInput {
		const { version, config } = this.getToolsConfig(tools);
		return {
			mode: "live",
			state,
			javascript: "",
			bindings,
			toolsVersion: version,
			tools: config,
			maxStateBytes: (this.options.maxHeapMiB * 1024 * 1024) / 8,
		};
	}
	private async requireCompiler(signal?: AbortSignal): Promise<TsCompiler> {
		const runtime =
			this.runtime ?? (await loadTsRuntime(this.options.agentDir, signal));
		signal?.throwIfAborted();
		this.runtime = runtime;
		try {
			this.compiler ??= new TsCompiler(runtime, {
				cwd: this.importOptions.cwd,
			});
		} catch (cause) {
			throw this.compilerFailure(cause);
		}
		return this.compiler;
	}
	private compilerFailure(cause: unknown): Error {
		return new Error(
			"TypeScript compiler is unavailable in this environment. Ask the user to check the installation or retry after notebook restart.",
			{ cause },
		);
	}
	private async scanImports(
		compiler: TsCompiler,
		source: string,
	): Promise<string[]> {
		try {
			return await compiler.scanImports(source);
		} catch (error) {
			throw this.compilerFailure(error);
		}
	}
	async validateCheckpoint(
		state: PortableState,
		name: string,
		checkpoint: NonNullable<BindingRecipe["checkpoint"]>,
	): Promise<void> {
		for (const helper of [checkpoint.snapshot, checkpoint.restore]) {
			const binding = state.bindings[helper];
			if (!binding?.source && !binding?.module)
				throw new Error(
					`TS checkpoint helper ${helper} must be a named portable top-level function or import`,
				);
			if (helper === name)
				throw new Error(
					"TS checkpoint helpers must differ from the registered binding",
				);
		}
		const compiler = await this.requireCompiler();
		const baseline = await this.baselineInfo(compiler, state.bindings);
		const imports = await resolveTsImports(baseline.imports, {
			...this.importOptions,
			compiler,
		});
		const contentOccupied = Object.hasOwn(state.bindings, "content");
		const audioOccupied =
			Object.hasOwn(state.bindings, "audio") &&
			state.bindings["audio"]?.kind !== "type";
		const result = await compiler.check({
			source: `const __checkpointData = await ${checkpoint.snapshot}(${name}); const __checkpointValue: typeof ${name} = await ${checkpoint.restore}(__checkpointData);`,
			baselineDeclarations: baseline.declarations,
			contentOccupied,
			audioOccupied,
			globalsDeclaration:
				tsGlobalDeclarations(state.bindings) +
				"\ndeclare const tools: Record<string, unknown>;",
			moduleResolutions: imports.moduleResolutions,
		});
		if (!result.ok)
			throw new Error(
				`TS checkpoint helpers are incompatible: ${result.diagnostics.map((diagnostic) => `TS${diagnostic.code} ${diagnostic.message}`).join("; ")}`,
			);
	}
	async validateDeclarations(state: PortableState): Promise<void> {
		const compiler = await this.requireCompiler();
		const baseline = await this.baselineInfo(compiler, state.bindings);
		if (!baseline.declarations) return;
		const imports = await resolveTsImports(baseline.imports, {
			...this.importOptions,
			compiler,
		});
		const contentOccupied = Object.hasOwn(state.bindings, "content");
		const audioOccupied =
			Object.hasOwn(state.bindings, "audio") &&
			state.bindings["audio"]?.kind !== "type";
		const result = await compiler.check({
			source: "",
			baselineDeclarations: baseline.declarations,
			contentOccupied,
			audioOccupied,
			globalsDeclaration:
				tsGlobalDeclarations(state.bindings) +
				"\ndeclare const tools: Record<string, unknown>;",
			moduleResolutions: imports.moduleResolutions,
		});
		if (!result.ok)
			throw new Error(
				`TS declarations would become invalid; retain their type dependencies or release dependent bindings together: ${result.diagnostics.map((diagnostic) => `TS${diagnostic.code} ${diagnostic.message}`).join("; ")}`,
			);
	}
}
