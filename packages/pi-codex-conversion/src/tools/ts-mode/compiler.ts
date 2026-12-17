import { parse as parseJs, type AnyNode } from "acorn";
import { isBuiltin } from "node:module";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type {
	API,
	RawCompilerOptions,
	Diagnostic,
	ModuleResolver,
	Snapshot,
	SyntheticProjectId,
} from "tsrs/async";
import type { Node } from "tsrs/ast";
import { applyEdits, compilerAst } from "./compiler-ast.js";
import { startTsCompiler, type TsCompilerProcess } from "./compiler-process.ts";
import type { TsRuntime } from "./runtime.ts";
import type {
	TsBinding,
	TsCompileInput,
	TsCompileResult,
	TsDiagnostic,
	TsImport,
	TsImportReference,
} from "./compiler-contract.js";

function diagnostic(
	value: Diagnostic,
	fileName: string,
	prefixLines: number,
): TsDiagnostic {
	const lineOffset =
		value.fileName === fileName &&
		value.startPosition &&
		value.startPosition.line >= prefixLines
			? prefixLines
			: 0;
	return {
		code: value.code,
		message: value.text,
		...(value.fileName ? { file: value.fileName } : {}),
		...(value.startPosition
			? {
					line: value.startPosition.line + 1 - lineOffset,
					column: value.startPosition.character + 1,
				}
			: {}),
	};
}

function isImmutableSpecifier(specifier: string): boolean {
	return isBuiltin(specifier) || specifier.startsWith("npm:");
}

function countNewlines(text: string): number {
	let count = 0;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) count++;
	}
	return count;
}

const TRAILING_EMPTY_EXPORT_RE = /\n?export \{\};\s*$/;

interface PreScanResult {
	names: string[];
	exportNames: string[];
	hasDependencies: boolean;
	strictDirective: boolean;
	unsupportedMeta: boolean;
}

function collectAcornPatternNames(node: AnyNode, out: string[]): void {
	switch (node.type) {
		case "Identifier":
			out.push(node.name);
			break;
		case "ArrayPattern":
			for (const element of node.elements) {
				if (element) collectAcornPatternNames(element, out);
			}
			break;
		case "ObjectPattern":
			for (const prop of node.properties) {
				if (prop.type === "Property") collectAcornPatternNames(prop.value, out);
				else collectAcornPatternNames(prop.argument, out);
			}
			break;
		case "AssignmentPattern":
			collectAcornPatternNames(node.left, out);
			break;
		case "RestElement":
			collectAcornPatternNames(node.argument, out);
			break;
	}
}

function tryAcornPreScan(
	source: string,
	baselineDeclarations: string,
	initialHasDependencies: boolean,
): PreScanResult | undefined {
	if (source.includes("///") || baselineDeclarations.includes("///"))
		return undefined;
	if (
		baselineDeclarations.includes("import") ||
		baselineDeclarations.includes("export")
	) {
		const lines = baselineDeclarations.split("\n");
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i]!.trim();
			if (!line.startsWith("import ") && !line.startsWith("export ")) continue;
			const match = /\bfrom\s+("([^"]+)"|'([^']+)')\s*;?$/.exec(line);
			const spec = match?.[2] ?? match?.[3];
			if (!spec || !isImmutableSpecifier(spec)) return undefined;
		}
	}
	let program: ReturnType<typeof parseJs>;
	try {
		program = parseJs(source, {
			ecmaVersion: "latest",
			sourceType: "module",
			allowAwaitOutsideFunction: true,
		});
	} catch {
		return undefined;
	}
	let strictDirective = false;
	for (const stmt of program.body) {
		if (
			stmt.type !== "ExpressionStatement" ||
			stmt.expression.type !== "Literal" ||
			typeof stmt.expression.value !== "string"
		)
			break;
		if (stmt.expression.value === "use strict") strictDirective = true;
	}
	const namesSet = new Set<string>();
	const exported = new Set<string>();
	let hasDependencies = initialHasDependencies;
	const addDeclared = (stmt: AnyNode, isExported: boolean): void => {
		const found: string[] = [];
		if (stmt.type === "VariableDeclaration") {
			for (const decl of stmt.declarations)
				collectAcornPatternNames(decl.id, found);
		} else if (
			(stmt.type === "FunctionDeclaration" ||
				stmt.type === "ClassDeclaration") &&
			stmt.id
		) {
			found.push(stmt.id.name);
		}
		for (const name of found) {
			namesSet.add(name);
			if (isExported) exported.add(name);
		}
	};
	for (const stmt of program.body) {
		if (
			stmt.type === "VariableDeclaration" ||
			stmt.type === "FunctionDeclaration" ||
			stmt.type === "ClassDeclaration"
		) {
			addDeclared(stmt, false);
		} else if (stmt.type === "ImportDeclaration") {
			for (const spec of stmt.specifiers) namesSet.add(spec.local.name);
			if (
				typeof stmt.source.value !== "string" ||
				!isImmutableSpecifier(stmt.source.value)
			)
				hasDependencies = true;
		} else if (stmt.type === "ExportNamedDeclaration") {
			if (stmt.source) {
				if (
					typeof stmt.source.value !== "string" ||
					!isImmutableSpecifier(stmt.source.value)
				)
					hasDependencies = true;
			} else if (stmt.declaration) {
				addDeclared(stmt.declaration, true);
			} else {
				for (const spec of stmt.specifiers) {
					if (spec.local.type === "Identifier") exported.add(spec.local.name);
				}
			}
		} else if (stmt.type === "ExportDefaultDeclaration") {
			if (
				stmt.declaration.type === "FunctionDeclaration" ||
				stmt.declaration.type === "ClassDeclaration"
			) {
				addDeclared(stmt.declaration, false);
			}
		} else if (stmt.type === "ExportAllDeclaration") {
			if (
				typeof stmt.source.value !== "string" ||
				!isImmutableSpecifier(stmt.source.value)
			)
				hasDependencies = true;
		}
	}
	let unsupportedMeta = false;
	if (source.includes("import")) {
		const walk = (node: unknown, parent?: AnyNode): void => {
			if (!node || typeof node !== "object") return;
			if (Array.isArray(node)) {
				for (let i = 0; i < node.length; i++) walk(node[i], parent);
				return;
			}
			const n = node as AnyNode;
			if (n.type === "MetaProperty" && n.meta.name === "import") {
				if (
					!(
						parent &&
						parent.type === "MemberExpression" &&
						!parent.computed &&
						parent.object === n &&
						parent.property.type === "Identifier" &&
						parent.property.name === "url"
					)
				)
					unsupportedMeta = true;
			} else if (n.type === "ImportExpression") {
				const arg = n.source;
				if (
					arg.type !== "Literal" ||
					typeof arg.value !== "string" ||
					!isImmutableSpecifier(arg.value)
				)
					hasDependencies = true;
			}
			for (const key in n) {
				if (key === "type" || key === "start" || key === "end") continue;
				const child = (n as unknown as Record<string, unknown>)[key];
				if (child && typeof child === "object") walk(child, n);
			}
		};
		walk(program);
	}
	const names = [...namesSet];
	return {
		names,
		exportNames: names.filter((name) => !exported.has(name)),
		hasDependencies,
		strictDirective,
		unsupportedMeta,
	};
}

/** One persistent compiler child per session; execution workers never own it. */
export class TsCompiler {
	private readonly runtime: TsRuntime;
	private readonly syntax: ReturnType<typeof compilerAst>;
	private readonly process: Promise<TsCompilerProcess>;
	private readonly fileName: string;
	private readonly globalsFileName: string;
	private readonly options: RawCompilerOptions;
	private snapshot: Snapshot | undefined;
	private snapshotHasDependencies = false;
	private globals:
		| {
				declaration: string;
				contentOccupied: boolean;
				audioOccupied: boolean;
				source: string;
				prefix: string;
		  }
		| undefined;
	private snapshotGlobals: string | undefined;
	private resolver:
		| { mappings: ReadonlyMap<string, string>; moduleResolver: ModuleResolver }
		| undefined;
	private programId: SyntheticProjectId | undefined;
	private queue: Promise<void> = Promise.resolve();
	private closed = false;

	constructor(runtime: TsRuntime, options: { cwd: string }) {
		this.runtime = runtime;
		this.syntax = compilerAst(runtime);
		this.process = startTsCompiler(runtime, options);
		// tsrs reports diagnostic file names with forward slashes even on Windows.
		this.fileName = join(options.cwd, "__pi_ts_cell.mts").replaceAll(sep, "/");
		this.globalsFileName = join(dirname(this.fileName), "__pi_ts_globals.mts");
		this.options = {
			target: runtime.ast.ScriptTarget.ESNext,
			module: runtime.api.ModuleKind.ESNext,
			moduleResolution: runtime.api.ModuleResolutionKind.Bundler,
			strict: true,
			skipLibCheck: true,
			declaration: true,
			preserveConstEnums: true,
			resolveJsonModule: true,
			types: ["node"],
			typeRoots: runtime.typeRoots,
		};
	}

	compile(input: TsCompileInput): Promise<TsCompileResult> {
		return this.withApi(() => this.compileCell(input));
	}

	/** Lightweight diagnostic-only check for declarations/checkpoints; preserves cached globals when compatible. */
	check(
		input: TsCompileInput & {
			contentOccupied?: boolean;
			audioOccupied?: boolean;
		},
	): Promise<{ ok: true } | { ok: false; diagnostics: TsDiagnostic[] }> {
		return this.withApi(() => this.checkOnly(input));
	}

	/** Import graph compilation borrows this owner; it must not close the API. */
	withApi<T>(
		operation: (api: API, runtime: TsRuntime) => Promise<T>,
	): Promise<T> {
		if (this.closed)
			return Promise.reject(new Error("TypeScript session is closed."));
		const result = this.queue.then(async () =>
			operation((await this.process).api, this.runtime),
		);
		this.queue = result.then(
			() => {},
			() => {},
		);
		return result;
	}

	async scanImports(source: string): Promise<string[]> {
		if (!source.includes("import") && !source.includes("export")) return [];
		return [
			...new Set(
				(await this.scanImportReferences(source)).map(
					(reference) => reference.specifier,
				),
			),
		];
	}

	scanImportReferences(source: string): Promise<TsImportReference[]> {
		if (this.closed)
			return Promise.reject(new Error("TypeScript session is closed."));
		if (!source.includes("import") && !source.includes("export"))
			return Promise.resolve([]);
		const result = this.queue.then(async () => {
			const { api } = await this.process;
			const lease = await api.createSourceFile(this.fileName, source);
			try {
				const references: TsImportReference[] = [];
				const add = (node: Node): void => {
					if (this.runtime.ast.isStringLiteral(node))
						references.push({
							specifier: node.text,
							start: node.getStart(lease.sourceFile),
							end: node.end,
						});
				};
				const walk = (node: Node): void => {
					if (this.runtime.ast.isImportDeclaration(node))
						add(node.moduleSpecifier);
					if (
						this.runtime.ast.isExportDeclaration(node) &&
						node.moduleSpecifier
					)
						add(node.moduleSpecifier);
					if (
						this.runtime.ast.isImportTypeNode(node) &&
						this.runtime.ast.isLiteralTypeNode(node.argument)
					)
						add(node.argument.literal);
					if (
						this.runtime.ast.isCallExpression(node) &&
						node.expression.kind === this.runtime.ast.SyntaxKind.ImportKeyword
					) {
						const first = node.arguments?.[0];
						if (first) add(first);
					}
					node.forEachChild(walk);
				};
				walk(lease.sourceFile);
				return references;
			} finally {
				await lease.dispose();
			}
		});
		this.queue = result.then(
			() => {},
			() => {},
		);
		return result;
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		await this.queue;
		try {
			await this.snapshot?.dispose();
		} finally {
			try {
				await this.resolver?.moduleResolver.dispose();
			} finally {
				await (await this.process.catch(() => undefined))?.close();
			}
		}
	}

	private async ensureGlobals(
		api: API,
		globalsDeclaration: string,
		contentOccupied: boolean,
		audioOccupied: boolean,
		reuseCompatible = false,
	): Promise<NonNullable<TsCompiler["globals"]>> {
		if (
			this.globals &&
			(this.globals.declaration === globalsDeclaration ||
				(reuseCompatible &&
					this.globals.contentOccupied === contentOccupied &&
					this.globals.audioOccupied === audioOccupied))
		) {
			return this.globals;
		}
		const lease = await api.createSourceFile(
			this.globalsFileName,
			globalsDeclaration,
		);
		try {
			const names = [
				...new Set(
					this.syntax
						.inventory(lease.sourceFile)
						.map((binding) => binding.name),
				),
			];
			this.globals = {
				declaration: globalsDeclaration,
				contentOccupied,
				audioOccupied,
				source: `${globalsDeclaration}\nexport { ${names.join(", ")} };`,
				prefix: names.length
					? `import { ${names.join(", ")} } from "./__pi_ts_globals.mjs";\n`
					: "",
			};
			return this.globals;
		} finally {
			await lease.dispose();
		}
	}

	private async resolveModuleResolver(
		api: API,
		moduleResolutions?: ReadonlyMap<string, string>,
	): Promise<TsCompiler["resolver"]> {
		const mappings = new Map(moduleResolutions);
		const previousResolver = this.resolver;
		if (
			previousResolver &&
			mappings.size === previousResolver.mappings.size &&
			[...mappings].every(
				([name, path]) => previousResolver.mappings.get(name) === path,
			)
		) {
			return previousResolver;
		}
		if (!mappings.size) return undefined;
		return {
			mappings,
			moduleResolver: await api.createModuleResolver(this.options, {
				moduleResolutions: {
					fallback: "resolve",
					entries: [...mappings].map(([moduleName, resolvedFileName]) => ({
						moduleName,
						result: { resolvedFileName },
					})),
				},
			}),
		};
	}

	private hasMutableModuleResolution(
		moduleResolutions?: ReadonlyMap<string, string>,
	): boolean {
		if (!moduleResolutions?.size) return false;
		for (const specifier of moduleResolutions.keys()) {
			if (!isImmutableSpecifier(specifier)) return true;
		}
		return false;
	}

	private async updateSnapshot(
		api: API,
		source: string,
		globalsSource: string,
		hasDependencies: boolean,
		resolver: TsCompiler["resolver"],
		extraDispose?: () => Promise<void>,
		deferDispose = false,
	): Promise<{
		next: Snapshot;
		program: NonNullable<ReturnType<Snapshot["getProgram"]>>;
		globalsChanged: boolean;
		disposeOld?: () => Promise<void>;
	}> {
		const old = this.snapshot;
		const previousResolver = this.resolver;
		const resolverChanged = previousResolver !== resolver;
		const moduleResolver = resolver?.moduleResolver;
		// Disk imports need a full refresh, including when leaving their graph.
		// A fresh program avoids updating a graph whose caches are discarded anyway.
		const refresh = hasDependencies || this.snapshotHasDependencies;
		const globalsChanged = this.snapshotGlobals !== globalsSource;

		let next: Snapshot;
		if (old && this.programId && !refresh) {
			const batch = api.batchContext();
			try {
				const disposeExtraPromise = extraDispose?.();
				const updatePromise = old.update({
					fileSystem: this.runtime.fs.createFileSystemLayer([
						[this.fileName, source],
						[this.globalsFileName, globalsSource],
					]),
					fileNotifications: {
						changed: globalsChanged
							? [this.fileName, this.globalsFileName]
							: [this.fileName],
					},
					reconfigurePrograms: [
						{
							id: this.programId,
							rootFiles: [this.fileName],
							compilerOptions: this.options,
							options: { moduleResolver },
						},
					],
				});
				batch[Symbol.dispose]();
				if (disposeExtraPromise) await disposeExtraPromise;
				next = await updatePromise;
			} catch (error) {
				batch[Symbol.dispose]();
				throw error;
			}
		} else {
			if (extraDispose) await extraDispose();
			next = await api.createSnapshot({
				fileSystem: this.runtime.fs.createFileSystemLayer([
					[this.fileName, source],
					[this.globalsFileName, globalsSource],
				]),
				fileNotifications: { invalidateAll: refresh },
				createPrograms: [
					{
						rootFiles: [this.fileName],
						compilerOptions: this.options,
						options: { moduleResolver },
					},
				],
			});
		}
		this.snapshot = next;
		this.snapshotGlobals = globalsSource;
		this.snapshotHasDependencies = hasDependencies;
		this.resolver = resolver;
		const disposeOld =
			old || resolverChanged
				? async () => {
						const p1 = old?.dispose();
						const p2 = resolverChanged
							? previousResolver?.moduleResolver.dispose()
							: undefined;
						await p1;
						await p2;
					}
				: undefined;
		if (!deferDispose && disposeOld) {
			const batch = api.batchContext();
			try {
				const p = disposeOld();
				batch[Symbol.dispose]();
				await p;
			} catch (error) {
				batch[Symbol.dispose]();
				throw error;
			}
		}
		const program =
			next.operation.createdPrograms?.[0] ??
			(this.programId ? next.getProgram(this.programId) : undefined);
		if (!program) throw new Error("TypeScript could not prepare the cell.");
		this.programId = program.getProject().id;
		return {
			next,
			program,
			globalsChanged,
			...(deferDispose && disposeOld ? { disposeOld } : {}),
		};
	}

	private async checkOnly(
		input: TsCompileInput & {
			contentOccupied?: boolean;
			audioOccupied?: boolean;
		},
	): Promise<{ ok: true } | { ok: false; diagnostics: TsDiagnostic[] }> {
		const { api } = await this.process;
		const globalsDeclaration = input.globalsDeclaration ?? "";
		const globals = await this.ensureGlobals(
			api,
			globalsDeclaration,
			input.contentOccupied ?? false,
			input.audioOccupied ?? false,
			true,
		);
		const prefix = `${globals.prefix}${input.baselineDeclarations}\n`;
		const prefixLines = countNewlines(prefix);
		const report = (value: Diagnostic): TsDiagnostic =>
			diagnostic(value, this.fileName, prefixLines);
		const source = `${prefix}${input.source}\nexport {};\n`;
		const hasDependencies = this.hasMutableModuleResolution(
			input.moduleResolutions,
		);
		const resolver = await this.resolveModuleResolver(
			api,
			input.moduleResolutions,
		);
		try {
			const { program, globalsChanged } = await this.updateSnapshot(
				api,
				source,
				globals.source,
				hasDependencies,
				resolver,
			);
			const diagTarget =
				!hasDependencies && !globalsChanged ? this.fileName : undefined;
			const batch = api.batchContext();
			let syntacticP: Promise<readonly Diagnostic[]>;
			let semanticP: Promise<readonly Diagnostic[]>;
			let globalP: Promise<readonly Diagnostic[]>;
			try {
				syntacticP = program.getSyntacticDiagnostics(diagTarget);
				semanticP = program.getSemanticDiagnostics(diagTarget);
				globalP = program.getGlobalDiagnostics();
			} finally {
				batch[Symbol.dispose]();
			}
			const [syntactic, semantic, globalDiags] = await Promise.all([
				syntacticP,
				semanticP,
				globalP,
			]);
			const errors = [...syntactic, ...semantic, ...globalDiags].filter(
				(value) => value.category === 1,
			);
			if (errors.length) return { ok: false, diagnostics: errors.map(report) };
			return { ok: true };
		} finally {
			if (this.resolver !== resolver) await resolver?.moduleResolver.dispose();
		}
	}

	private async compileCell(input: TsCompileInput): Promise<TsCompileResult> {
		const { api } = await this.process;
		// A checked module reuses toolkit types without leaking them into user imports.
		// Keep .mts: skipLibCheck would suppress errors in a declaration-only file.
		const globalsDeclaration = input.globalsDeclaration ?? "";
		const contentOccupied = !globalsDeclaration.includes(
			"declare function content(",
		);
		const audioOccupied = !globalsDeclaration.includes(
			"declare function audio(",
		);
		const globals = await this.ensureGlobals(
			api,
			globalsDeclaration,
			contentOccupied,
			audioOccupied,
		);
		const prefix = `${globals.prefix}${input.baselineDeclarations}\n`;
		const prefixLines = countNewlines(prefix);
		const report = (value: Diagnostic): TsDiagnostic =>
			diagnostic(value, this.fileName, prefixLines);
		const initialHasDependencies = this.hasMutableModuleResolution(
			input.moduleResolutions,
		);
		let names: string[];
		let exportNames: string[];
		let hasDependencies = initialHasDependencies;
		let strictDirective = false;
		let disposeLease: (() => Promise<void>) | undefined;

		const fastScan = tryAcornPreScan(
			input.source,
			input.baselineDeclarations,
			initialHasDependencies,
		);
		if (fastScan) {
			if (fastScan.unsupportedMeta) {
				return {
					ok: false,
					diagnostics: [
						{
							code: 0,
							message:
								"Only import.meta.url is available in notebook cells. Use other import.meta APIs inside an imported module.",
						},
					],
				};
			}
			names = fastScan.names;
			exportNames = fastScan.exportNames;
			hasDependencies = fastScan.hasDependencies;
			strictDirective = fastScan.strictDirective;
		} else {
			const lease = await api.createSourceFile(
				this.fileName,
				prefix + input.source,
			);
			let leaseDisposed = false;
			disposeLease = async (): Promise<void> => {
				if (leaseDisposed) return;
				leaseDisposed = true;
				await lease.dispose();
			};
			try {
				const file = lease.sourceFile;
				const inventory = this.syntax.inventory(file, prefix.length);
				names = [...new Set(inventory.map((binding) => binding.name))];
				for (let i = 0; i < file.statements.length; i++) {
					const node = file.statements[i]!;
					if (node.getStart(file) < prefix.length) continue;
					if (
						!this.runtime.ast.isExpressionStatement(node) ||
						!this.runtime.ast.isStringLiteral(node.expression)
					)
						break;
					if (/^(['"])use strict\1$/.test(node.expression.getText(file)))
						strictDirective = true;
				}
				const exported = new Set<string>();
				if (names.length > 0) {
					for (const statement of file.statements) {
						if (statement.getStart(file) < prefix.length) continue;
						if (
							this.runtime.ast.isExportDeclaration(statement) &&
							!statement.moduleSpecifier &&
							statement.exportClause &&
							this.runtime.ast.isNamedExports(statement.exportClause)
						) {
							for (const item of statement.exportClause.elements)
								exported.add(item.name.text);
						} else {
							const mods = this.syntax.modifiers(statement);
							let hasExport = false;
							let hasDefault = false;
							for (let m = 0; m < mods.length; m++) {
								const kind = mods[m]!.kind;
								if (kind === this.runtime.ast.SyntaxKind.ExportKeyword)
									hasExport = true;
								else if (kind === this.runtime.ast.SyntaxKind.DefaultKeyword)
									hasDefault = true;
							}
							if (hasExport && !hasDefault) {
								for (const binding of inventory)
									if (
										binding.node.pos >= statement.pos &&
										binding.node.end <= statement.end
									)
										exported.add(binding.name);
							}
						}
					}
				}
				exportNames = names.filter((name) => !exported.has(name));
				hasDependencies ||= Boolean(
					file.referencedFiles.length ||
					file.typeReferenceDirectives.length ||
					file.libReferenceDirectives.length,
				);
				let unsupportedMeta = false;
				const checkSpecifier = (specifierNode: Node | undefined): boolean => {
					if (
						specifierNode &&
						this.runtime.ast.isStringLiteral(specifierNode)
					) {
						return !isImmutableSpecifier(specifierNode.text);
					}
					return true;
				};
				const needsMetaOrDepWalk =
					input.source.includes("import") ||
					input.source.includes("export") ||
					input.baselineDeclarations.includes("import") ||
					input.baselineDeclarations.includes("export");
				if (needsMetaOrDepWalk) {
					const walk = (node: Node, parent?: Node): void => {
						// The virtual toolkit import is owned here, not a disk dependency.
						if (node !== file && node.getStart(file) < globals.prefix.length)
							return;
						if (
							this.runtime.ast.isMetaProperty(node) &&
							node.keywordToken === this.runtime.ast.SyntaxKind.ImportKeyword &&
							!(
								parent &&
								this.runtime.ast.isPropertyAccessExpression(parent) &&
								parent.expression === node &&
								parent.name.text === "url"
							)
						)
							unsupportedMeta = true;
						if (!hasDependencies) {
							if (this.runtime.ast.isImportDeclaration(node)) {
								if (checkSpecifier(node.moduleSpecifier))
									hasDependencies = true;
							} else if (this.runtime.ast.isImportTypeNode(node)) {
								const lit = this.runtime.ast.isLiteralTypeNode(node.argument)
									? node.argument.literal
									: undefined;
								if (checkSpecifier(lit)) hasDependencies = true;
							} else if (
								node.kind ===
								this.runtime.ast.SyntaxKind.ImportEqualsDeclaration
							) {
								hasDependencies = true;
							} else if (
								this.runtime.ast.isExportDeclaration(node) &&
								node.moduleSpecifier
							) {
								if (checkSpecifier(node.moduleSpecifier))
									hasDependencies = true;
							} else if (
								this.runtime.ast.isCallExpression(node) &&
								node.expression.kind ===
									this.runtime.ast.SyntaxKind.ImportKeyword
							) {
								if (checkSpecifier(node.arguments?.[0])) hasDependencies = true;
							}
						}
						node.forEachChild((child) => walk(child, node));
					};
					walk(file);
				}
				if (unsupportedMeta) {
					await disposeLease();
					return {
						ok: false,
						diagnostics: [
							{
								code: 0,
								message:
									"Only import.meta.url is available in notebook cells. Use other import.meta APIs inside an imported module.",
							},
						],
					};
				}
			} catch (error) {
				await disposeLease();
				throw error;
			}
		}
		if (
			names.some(
				(name) => name === "__tsImport" || name === "__tsRegisterRecipe",
			)
		) {
			await disposeLease?.();
			return {
				ok: false,
				diagnostics: [
					{
						code: 0,
						message:
							"Binding names starting with __ are reserved. Choose another binding name.",
					},
				],
			};
		}
		const source =
			prefix + input.source + `\nexport { ${exportNames.join(", ")} };\n`;
		const resolver = await this.resolveModuleResolver(
			api,
			input.moduleResolutions,
		);
		try {
			const { program, globalsChanged, disposeOld } = await this.updateSnapshot(
				api,
				source,
				globals.source,
				hasDependencies,
				resolver,
				disposeLease,
				true,
			);
			const diagTarget =
				!hasDependencies && !globalsChanged ? this.fileName : undefined;
			const hasBindings = names.length > 0;
			const reuseSourceAsJs =
				fastScan !== undefined &&
				!hasBindings &&
				!strictDirective &&
				!input.source.includes("import") &&
				!input.source.includes("export");
			const batch = api.batchContext();
			let disposeOldP: Promise<void> | undefined;
			let syntacticP: Promise<readonly Diagnostic[]>;
			let semanticP: Promise<readonly Diagnostic[]>;
			let globalP: Promise<readonly Diagnostic[]>;
			let fileP: Promise<import("tsrs/ast").SourceFile | undefined> | undefined;
			let emitP: ReturnType<typeof program.getJavaScriptEmit> | undefined;
			let declP: ReturnType<typeof program.getDeclarationEmit> | undefined;
			try {
				disposeOldP = disposeOld?.();
				syntacticP = program.getSyntacticDiagnostics(diagTarget);
				semanticP = program.getSemanticDiagnostics(diagTarget);
				globalP = program.getGlobalDiagnostics();
				if (hasBindings) {
					fileP = program.getSourceFile(this.fileName);
					declP = program.getDeclarationEmit([this.fileName]);
				}
				if (!reuseSourceAsJs) {
					emitP = program.getJavaScriptEmit([this.fileName]);
				}
			} finally {
				batch[Symbol.dispose]();
			}
			const [, syntactic, semantic, globalDiags, file, emitted, declarations] =
				await Promise.all([
					disposeOldP,
					syntacticP,
					semanticP,
					globalP,
					fileP ?? Promise.resolve(undefined),
					emitP ?? Promise.resolve(undefined),
					declP ?? Promise.resolve(undefined),
				]);
			const errors = [...syntactic, ...semantic, ...globalDiags].filter(
				(value) => {
					if (value.category !== 1) return false;
					const implicitCellParameter =
						value.code === 7006 &&
						value.fileName === this.fileName &&
						value.startPosition &&
						value.startPosition.line >= prefixLines;
					return !implicitCellParameter;
				},
			);
			if (errors.length) return { ok: false, diagnostics: errors.map(report) };
			if (reuseSourceAsJs) {
				return {
					ok: true,
					javascript: input.source,
					declarations: "",
					bindings: [],
					imports: [],
				};
			}
			const emissionErrors = [
				...(emitted?.diagnostics ?? []),
				...(declarations?.diagnostics ?? []),
			].filter((value) => value.category === 1);
			if (emissionErrors.length)
				return { ok: false, diagnostics: emissionErrors.map(report) };
			const javascript = emitted
				? [...emitted.outputFiles].find(([name]) => /\.m?js$/.test(name))?.[1]
						.text
				: undefined;
			if (javascript === undefined)
				throw new Error("TypeScript did not emit the cell.");

			const bindings: TsBinding[] = [];
			let imports: TsImport[] = [];

			if (hasBindings) {
				if (!file) throw new Error("TypeScript could not read the cell.");
				const declarationText = declarations
					? [...declarations.outputFiles].find(([name]) =>
							/\.d\.m?ts$/.test(name),
						)?.[1].text
					: undefined;
				if (declarationText === undefined)
					throw new Error("TypeScript did not emit the cell.");
				const nodes = [
					...new Map(
						this.syntax
							.inventory(file, prefix.length)
							.map((binding) => [binding.name, binding]),
					).values(),
				];
				const checker = program.getProject().checker;
				// Parse emitted .d.mts ONCE for all non-import bindings instead of N times.
				const needsDeclParse = nodes.some(
					(binding) => !this.runtime.ast.isImportDeclaration(binding.node),
				);
				const declLease = needsDeclParse
					? await api.createSourceFile(
							this.fileName.replace(".mts", ".d.mts"),
							declarationText,
						)
					: undefined;
				try {
					const declInventory = declLease
						? this.syntax.inventory(declLease.sourceFile)
						: [];
					const declByName = new Map<string, typeof declInventory>();
					for (let i = 0; i < declInventory.length; i++) {
						const item = declInventory[i]!;
						const list = declByName.get(item.name);
						if (list) list.push(item);
						else declByName.set(item.name, [item]);
					}

					const resolveBindingType = async (
						binding: (typeof nodes)[number],
					): Promise<string> => {
						if (binding.kind === "type") return binding.name;
						const symbol = await checker.resolveName(
							binding.name,
							this.runtime.api.SymbolFlags.Value |
								this.runtime.api.SymbolFlags.Alias,
							binding.node,
						);
						return checker.typeToString(
							symbol
								? await checker.getTypeOfSymbol(symbol)
								: await checker.getTypeAtLocation(binding.node),
							binding.node,
							this.runtime.api.TypeFormatFlags.NoTruncation |
								this.runtime.api.TypeFormatFlags.UseFullyQualifiedType,
						);
					};

					const buildBinding = async (
						binding: (typeof nodes)[number],
					): Promise<TsBinding> => {
						let declaration: string;
						let type = "";
						if (this.runtime.ast.isImportDeclaration(binding.node)) {
							const recipe = this.syntax.importRecipe(binding.node);
							const imported = recipe?.bindings.find(
								(value) => value.local === binding.name,
							);
							if (recipe && imported) {
								const clause =
									imported.imported === "*"
										? `* as ${binding.name}`
										: imported.imported === "default"
											? binding.name
											: `{ ${imported.imported} as ${binding.name} }`;
								const attributes =
									binding.kind !== "type" && recipe.attributes
										? ` with ${JSON.stringify(recipe.attributes)}`
										: "";
								declaration = `import${binding.kind === "type" ? " type" : ""} ${clause} from ${JSON.stringify(recipe.specifier)}${attributes};`;
							} else {
								type = await resolveBindingType(binding);
								declaration = `declare ${binding.kind === "let" ? "let" : "const"} ${binding.name}: ${type};`;
							}
						} else {
							const matched = declByName.get(binding.name) ?? [];
							const needsTypeFallback =
								matched.length === 0 ||
								matched.some(
									(item) =>
										this.runtime.ast.isVariableDeclaration(item.node) &&
										!this.runtime.ast.isIdentifier(item.node.name),
								);
							if (needsTypeFallback) type = await resolveBindingType(binding);
							const rendered = matched.map((item) => {
								if (
									this.runtime.ast.isVariableDeclaration(item.node) &&
									!this.runtime.ast.isIdentifier(item.node.name)
								)
									return `declare ${item.kind} ${binding.name}: ${type};`;
								const text = item.node
									.getText(declLease!.sourceFile)
									.replace(/^export\s+(?:default\s+)?/, "");
								if (
									(binding.kind === "function" || binding.kind === "class") &&
									!text.startsWith("declare ")
								)
									return `declare ${text}`;
								return item.kind === "const" || item.kind === "let"
									? `declare ${item.kind} ${text};`
									: text;
							});
							declaration =
								rendered.join("\n") ||
								`declare ${binding.kind === "let" ? "let" : "const"} ${binding.name}: ${type};`;
						}
						const freeRefs = await this.syntax.freeReferences(
							binding.functionNode ?? binding.node,
							checker,
							!binding.functionNode && binding.kind !== "type",
						);
						return {
							name: binding.name,
							kind: binding.kind,
							type,
							declaration,
							freeReferences: freeRefs,
						};
					};

					const built = await Promise.all(nodes.map(buildBinding));
					bindings.push(...built);
				} finally {
					await declLease?.dispose();
				}

				imports = file.statements
					.filter((node) => node.getStart(file) >= prefix.length)
					.flatMap((node) => {
						const recipe = this.syntax.importRecipe(node);
						return recipe ? [recipe] : [];
					});
			}

			const transformed = await this.executable(
				javascript,
				bindings,
				input.mode !== "live",
				strictDirective,
			);
			return {
				ok: true,
				javascript: transformed,
				declarations: bindings.map((binding) => binding.declaration).join("\n"),
				bindings,
				imports,
			};
		} finally {
			await disposeLease?.();
			// Failed snapshot creation still owns its unadopted resolver generation.
			if (this.resolver !== resolver) await resolver?.moduleResolver.dispose();
		}
	}

	private async executable(
		source: string,
		bindings: TsBinding[],
		strictContext: boolean,
		strictDirective: boolean,
	): Promise<string> {
		// Fast path: emitted JS with no bindings, no import, no strict directive, and only a trailing `export {};`.
		if (
			bindings.length === 0 &&
			!strictDirective &&
			!source.includes("import")
		) {
			const stripped = source.replace(TRAILING_EMPTY_EXPORT_RE, "");
			if (!stripped.includes("export")) return stripped;
		}
		const lease = await (
			await this.process
		).api.createSourceFile(this.fileName.replace(".mts", ".mjs"), source);
		try {
			const file = lease.sourceFile;
			const edits: { start: number; end: number; text: string }[] = [];
			const imports: string[] = [];
			const bindingByName = new Map(
				bindings.map((binding) => [binding.name, binding]),
			);
			for (const node of file.statements) {
				if (this.runtime.ast.isExportDeclaration(node))
					edits.push({ start: node.getStart(file), end: node.end, text: "" });
				else if (this.runtime.ast.isExportAssignment(node)) {
					edits.push({
						start: node.getStart(file),
						end: node.expression.getStart(file),
						text: "(",
					});
					edits.push({ start: node.expression.end, end: node.end, text: ");" });
				} else if (this.runtime.ast.isImportDeclaration(node)) {
					const recipe = this.syntax.importRecipe(node);
					if (!recipe) throw new Error("Unsupported TypeScript import.");
					const target = JSON.stringify(recipe.specifier);
					const importExpression = `await __tsImport(${target}${recipe.attributes ? `, ${JSON.stringify({ with: recipe.attributes })}` : ""})`;
					// Baseline imports retain type/namespace authority but their values are restored by the worker.
					const lines = recipe.bindings
						.filter(
							(binding) =>
								!binding.typeOnly && bindingByName.has(binding.local),
						)
						.map(
							(binding) =>
								`const ${binding.local} = (${importExpression})${binding.imported === "*" ? "" : `[${JSON.stringify(binding.imported)}]`};`,
						);
					if (lines.length) imports.push(lines.join("\n"));
					else if (!recipe.bindings.length)
						imports.push(`${importExpression};`);
					edits.push({ start: node.getStart(file), end: node.end, text: "" });
				} else {
					const anonymous =
						(this.runtime.ast.isFunctionDeclaration(node) ||
							this.runtime.ast.isClassDeclaration(node)) &&
						!node.name;
					for (const modifier of this.syntax.modifiers(node)) {
						if (
							modifier.kind === this.runtime.ast.SyntaxKind.ExportKeyword ||
							modifier.kind === this.runtime.ast.SyntaxKind.DefaultKeyword
						)
							edits.push({
								start: modifier.getStart(file),
								end: modifier.end,
								text:
									anonymous &&
									modifier.kind === this.runtime.ast.SyntaxKind.ExportKeyword
										? "("
										: "",
							});
					}
					if (anonymous)
						edits.push({ start: node.end, end: node.end, text: ");" });
				}
			}
			if (source.includes("import")) {
				const walk = (node: Node): void => {
					if (
						this.runtime.ast.isPropertyAccessExpression(node) &&
						this.runtime.ast.isMetaProperty(node.expression) &&
						node.expression.keywordToken ===
							this.runtime.ast.SyntaxKind.ImportKeyword &&
						node.name.text === "url"
					) {
						edits.push({
							start: node.getStart(file),
							end: node.end,
							text: JSON.stringify(pathToFileURL(this.fileName).href),
						});
					}
					if (
						this.runtime.ast.isCallExpression(node) &&
						node.expression.kind === this.runtime.ast.SyntaxKind.ImportKeyword
					)
						edits.push({
							start: node.expression.getStart(file),
							end: node.expression.end,
							text: "__tsImport",
						});
					node.forEachChild(walk);
				};
				walk(file);
			}
			const registrations: string[] = [];
			// Register only direct top-level functions, never closures returned by calls.
			// Registration preserves the original live function and its lexical environment.
			if (bindingByName.size > 0) {
				for (const node of this.syntax.inventory(file)) {
					const binding = bindingByName.get(node.name);
					if (!binding || !node.functionNode) continue;
					const functionNode = node.functionNode;
					const functionStart = functionNode.getStart(file);
					const functionEdits = edits
						.filter(
							(edit) =>
								edit.start >= functionStart &&
								edit.end <= functionNode.getEnd(),
						)
						.map((edit) => ({
							...edit,
							start: edit.start - functionStart,
							end: edit.end - functionStart,
						}));
					// Declarations recurse through their mutable outer binding, unlike named expressions.
					if (
						this.runtime.ast.isFunctionDeclaration(functionNode) &&
						functionNode.name
					)
						functionEdits.push({
							start: functionNode.name.getStart(file) - functionStart,
							end: functionNode.name.end - functionStart,
							text: "",
						});
					const text = applyEdits(
						functionNode.getText(file),
						functionEdits,
					).replace(/^export\s+/, "");
					// Encode creation strictness without adding a scope around the live lexical bindings.
					binding.source =
						strictContext || strictDirective
							? `(() => { "use strict"; return (${text}); })()`
							: `(${text})`;
					if (this.runtime.ast.isFunctionDeclaration(functionNode))
						registrations.push(
							`__tsRegisterRecipe(${JSON.stringify(binding.name)}, ${binding.name});`,
						);
					else {
						edits.push({
							start: functionStart,
							end: functionStart,
							text: `__tsRegisterRecipe(${JSON.stringify(binding.name)}, (`,
						});
						edits.push({
							start: functionNode.end,
							end: functionNode.end,
							text: "))",
						});
					}
				}
			}
			// Hoisted registrations/import bridges must not displace the user's directive prologue.
			const header = [
				strictDirective ? '"use strict";' : "",
				...imports,
				...registrations,
			].join("\n");
			return `${header}\n${applyEdits(source, edits)}`;
		} finally {
			await lease.dispose();
		}
	}
}
