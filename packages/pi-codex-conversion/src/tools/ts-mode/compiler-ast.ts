import type { BindingName, Node, SourceFile } from "tsrs/ast";
import type { Checker } from "tsrs/async";
import type { TsBinding, TsImport } from "./compiler-contract.js";
import type { TsRuntime } from "./runtime.ts";

export interface BindingNode {
	name: string;
	kind: TsBinding["kind"];
	node: Node;
	functionNode?: Node;
}

export function compilerAst(runtime: TsRuntime) {
	const {
		isArrowFunction,
		isBindingElement,
		isClassDeclaration,
		isEnumDeclaration,
		isFunctionDeclaration,
		isFunctionExpression,
		isIdentifier,
		isImportDeclaration,
		isInterfaceDeclaration,
		isModuleDeclaration,
		isNamedImports,
		isNamespaceImport,
		isStringLiteral,
		isTypeAliasDeclaration,
		isVariableStatement,
		isTypeNode,
		NodeFlags,
		SyntaxKind,
	} = runtime.ast;
	const { SymbolFlags } = runtime.api;

	function names(name: BindingName): string[] {
		if (isIdentifier(name)) return [name.text];
		return name.elements.flatMap((element) =>
			isBindingElement(element) && element.name ? names(element.name) : [],
		);
	}

	function modifiers(node: Node) {
		return isVariableStatement(node) ||
			isFunctionDeclaration(node) ||
			isClassDeclaration(node) ||
			isEnumDeclaration(node) ||
			isModuleDeclaration(node) ||
			isInterfaceDeclaration(node) ||
			isTypeAliasDeclaration(node)
			? (node.modifiers ?? [])
			: [];
	}

	function inventory(file: SourceFile, start = 0): BindingNode[] {
		const result: BindingNode[] = [];
		for (const statement of file.statements) {
			if (statement.getStart(file) < start) continue;
			if (isVariableStatement(statement)) {
				const kind =
					statement.declarationList.flags & NodeFlags.Const ? "const" : "let";
				for (const declaration of statement.declarationList.declarations) {
					const initializer = declaration.initializer;
					const functionNode =
						isIdentifier(declaration.name) &&
						initializer &&
						(isArrowFunction(initializer) || isFunctionExpression(initializer))
							? initializer
							: undefined;
					for (const name of names(declaration.name)) {
						result.push({
							name,
							kind,
							node: declaration,
							...(functionNode ? { functionNode } : {}),
						});
					}
				}
			} else if (isFunctionDeclaration(statement) && statement.name) {
				result.push({
					name: statement.name.text,
					kind: "function",
					node: statement,
					...(statement.body ? { functionNode: statement } : {}),
				});
			} else if (isClassDeclaration(statement) && statement.name) {
				result.push({
					name: statement.name.text,
					kind: "class",
					node: statement,
				});
			} else if (isEnumDeclaration(statement)) {
				result.push({
					name: statement.name.text,
					kind: "enum",
					node: statement,
				});
			} else if (
				isModuleDeclaration(statement) &&
				isIdentifier(statement.name)
			) {
				result.push({
					name: statement.name.text,
					kind: "namespace",
					node: statement,
				});
			} else if (
				isInterfaceDeclaration(statement) ||
				isTypeAliasDeclaration(statement)
			) {
				result.push({
					name: statement.name.text,
					kind: "type",
					node: statement,
				});
			} else if (isImportDeclaration(statement)) {
				const recipe = importRecipe(statement);
				for (const binding of recipe?.bindings ?? [])
					result.push({
						name: binding.local,
						kind: recipe?.typeOnly || binding.typeOnly ? "type" : "import",
						node: statement,
					});
			}
		}
		return result;
	}

	function importRecipe(node: Node): TsImport | undefined {
		if (!isImportDeclaration(node) || !isStringLiteral(node.moduleSpecifier))
			return undefined;
		const clause = node.importClause;
		const bindings: TsImport["bindings"] = [];
		if (clause?.name)
			bindings.push({ imported: "default", local: clause.name.text });
		if (clause?.namedBindings) {
			if (isNamespaceImport(clause.namedBindings))
				bindings.push({ imported: "*", local: clause.namedBindings.name.text });
			if (isNamedImports(clause.namedBindings)) {
				for (const element of clause.namedBindings.elements) {
					bindings.push({
						imported: element.propertyName?.text ?? element.name.text,
						local: element.name.text,
						...(element.isTypeOnly ? { typeOnly: true } : {}),
					});
				}
			}
		}
		const attributes: Record<string, string> = {};
		for (const attribute of node.attributes?.attributes ?? []) {
			if (isStringLiteral(attribute.value))
				attributes[attribute.name.text] = attribute.value.text;
		}
		return {
			specifier: node.moduleSpecifier.text,
			bindings,
			typeOnly: clause?.phaseModifier === SyntaxKind.TypeKeyword,
			...(Object.keys(attributes).length ? { attributes } : {}),
		};
	}

	/** Checker symbols distinguish local parameters/properties from captured bindings. */
	async function freeReferences(
		node: Node,
		checker: Checker,
		typesOnly = false,
	): Promise<string[]> {
		const identifiers: Node[] = [];
		const walk = (child: Node, inType = false): void => {
			const type = inType || isTypeNode(child);
			if (isIdentifier(child) && (!typesOnly || type)) identifiers.push(child);
			child.forEachChild((nested) => walk(nested, type));
		};
		walk(node);
		if (identifiers.length === 0) return [];
		const symbols = await checker.getSymbolAtLocation(identifiers);
		const nodeFile = node.getSourceFile();
		const nodeFilePath = (nodeFile as unknown as { path?: string }).path;
		const free = new Set<string>();
		const checkedSymbols = new Set<unknown>();
		for (let i = 0; i < symbols.length; i++) {
			const symbol = symbols[i];
			if (!symbol) continue;
			const symKey = (symbol as unknown as { id?: unknown }).id ?? symbol;
			if (checkedSymbols.has(symKey)) continue;
			checkedSymbols.add(symKey);
			if (
				!(
					symbol.flags &
					(SymbolFlags.Value | SymbolFlags.Type | SymbolFlags.Alias)
				) ||
				symbol.flags &
					(SymbolFlags.Property |
						SymbolFlags.Method |
						SymbolFlags.Accessor |
						SymbolFlags.EnumMember)
			)
				continue;
			// Skip resolving external lib.*.d.ts / @types/node declarations: any declaration
			// in another file cannot be locally declared inside `node`.
			if (symbol.declarations.length === 0) {
				free.add(symbol.name);
				continue;
			}
			if (
				nodeFilePath !== undefined &&
				symbol.declarations.some((declaration) => {
					const declPath = (declaration as unknown as { path?: string }).path;
					return declPath !== undefined && declPath !== nodeFilePath;
				})
			) {
				free.add(symbol.name);
				continue;
			}
			const declarations = await Promise.all(
				symbol.declarations.map((declaration) => declaration.resolve()),
			);
			if (
				declarations.length &&
				declarations.every(
					(declaration) =>
						declaration &&
						declaration.getSourceFile() === nodeFile &&
						declaration.pos >= node.pos &&
						declaration.end <= node.end,
				)
			)
				continue;
			free.add(symbol.name);
		}
		return [...free].sort();
	}

	return { inventory, importRecipe, freeReferences, modifiers };
}

export function applyEdits(
	source: string,
	edits: readonly { start: number; end: number; text: string }[],
): string {
	if (edits.length === 0) return source;
	const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
	const parts: string[] = [];
	let cursor = 0;
	for (let i = 0; i < sorted.length; i++) {
		const edit = sorted[i]!;
		if (edit.start > cursor) parts.push(source.slice(cursor, edit.start));
		if (edit.text) parts.push(edit.text);
		cursor = edit.end;
	}
	if (cursor < source.length) parts.push(source.slice(cursor));
	return parts.join("");
}
