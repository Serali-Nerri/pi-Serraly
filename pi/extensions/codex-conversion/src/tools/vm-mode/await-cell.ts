import { parse, type Options } from "acorn";

interface Syntax {
	type: string;
	start: number;
	end: number;
	kind?: string;
	await?: boolean;
	directive?: string;
	declarations?: Syntax[];
	body?: Syntax | Syntax[];
	[key: string]: unknown;
}

interface Edit {
	start: number;
	end: number;
	text: string;
}

export interface VmBindings {
	lexical: string[];
	vars: string[];
	functions: string[];
}
export type VmPlan = { source: string; bindings: VmBindings } & (
	| { awaited: true }
	| { awaited: false; parseError?: unknown }
);

const FUNCTION = new Set([
	"FunctionDeclaration",
	"FunctionExpression",
	"ArrowFunctionExpression",
	"StaticBlock",
]);
const HOST = `globalThis[Symbol.for("pi.vm-code/init")]`;
const CELL_SYNTAX: Options = {
	ecmaVersion: "latest",
	allowAwaitOutsideFunction: true,
	sourceType: "script",
};

/**
 * Awaited cells run as one module. `let`, `const` and `class` exist for the whole cell, and a
 * function closes over those bindings. Each declarator is published when its initializer
 * finishes, so a later rejection keeps the earlier value.
 */
export function planVmCell(
	source: string,
	bound: (name: string) => boolean = () => false,
): VmPlan {
	let program: Syntax;
	try {
		program = parse(source, CELL_SYNTAX) as unknown as Syntax;
	} catch (error) {
		if (declaredEarly(error)) throw error;
		return {
			awaited: false,
			source,
			bindings: noBindings(),
			parseError: withMissingClosingBraceHint(source, error),
		};
	}
	const bindings = scriptBindings(program, source);
	if (!source.includes("await") || !containsAwait(program))
		return { awaited: false, source, bindings };
	return {
		awaited: true,
		source: compileModule(source, program, bindings, bound),
		bindings,
	};
}

function withMissingClosingBraceHint(source: string, error: unknown): unknown {
	if (
		!(error instanceof SyntaxError) ||
		!("pos" in error) ||
		error.pos !== source.length
	)
		return error;
	const closed = `${source}\n}`;
	try {
		const { body } = parse(closed, CELL_SYNTAX);
		if (
			body.length === 1 &&
			body[0]?.type === "BlockStatement" &&
			body[0].end === closed.length
		)
			return new SyntaxError(
				`${error.message}\nNothing ran. Close the cell's opening block with } and retry.`,
			);
	} catch {
		// An EOF error alone does not identify the missing token.
	}
	return error;
}

function compileModule(
	source: string,
	program: Syntax,
	bindings: VmBindings,
	bound: (name: string) => boolean,
): string {
	const freshVars = bindings.vars.filter((name) => !bound(name));
	const header = moduleHeader(freshVars, bindings.functions);
	const body = statements(program);
	const headerAt = body[0]?.directive === "use strict" ? body[0].end : 0;
	const edits: Edit[] = [];
	if (header)
		edits.push({
			start: headerAt,
			end: headerAt,
			text: headerAt === 0 ? header : `\n${header}`,
		});
	for (const statement of body) {
		if (
			statement.directive === "use strict" ||
			statement.type === "FunctionDeclaration"
		)
			continue;
		if (statement.type === "ClassDeclaration") {
			const names = namesIn(statement["id"]);
			if (names.length)
				edits.push({
					start: statement.end,
					end: statement.end,
					text: `\n${bindCalls("class", names)};`,
				});
			continue;
		}
		if (
			statement.type === "VariableDeclaration" &&
			(statement.kind === "let" || statement.kind === "const") &&
			statement.declarations?.length
		) {
			edits.push({
				start: statement.start,
				end: statement.end,
				text: splitLexical(statement.kind, statement.declarations, source),
			});
			continue;
		}
		const rewritten = rewriteVars(statement, source);
		if (rewritten !== slice(statement, source))
			edits.push({
				start: statement.start,
				end: statement.end,
				text: rewritten,
			});
	}
	return apply(source, edits);
}

function moduleHeader(vars: string[], functions: string[]): string {
	const lines: string[] = [];
	if (vars.length)
		lines.push(`var ${vars.join(", ")};`, `${bindCalls("var", vars)};`);
	if (functions.length) lines.push(`${bindCalls("function", functions)};`);
	return lines.length ? `${lines.join("\n")}\n` : "";
}

function splitLexical(
	kind: string,
	declarators: Syntax[],
	source: string,
): string {
	return declarators
		.map((declarator) => {
			const names = namesIn(declarator["id"]);
			const declaration = `${kind} ${slice(declarator, source)};`;
			return names.length
				? `${declaration}\n${bindCalls(kind, names)};`
				: declaration;
		})
		.join("\n");
}

function bindCalls(kind: string, names: string[]): string {
	return names
		.map(
			(name) =>
				`${HOST}.bind(${JSON.stringify(kind)},${JSON.stringify(name)},() => ${name},function(){${name} = arguments[0]})`,
		)
		.join(";\n");
}

function rewriteVars(statement: Syntax, source: string): string {
	const edits: Edit[] = [];
	visit(statement, null, 0);
	const base = statement.start;
	return apply(
		slice(statement, source),
		edits.map((edit) => ({
			start: edit.start - base,
			end: edit.end - base,
			text: edit.text,
		})),
	);

	function visit(node: Syntax, parent: Syntax | null, depth: number): void {
		const next = FUNCTION.has(node.type) ? depth + 1 : depth;
		if (
			depth === 0 &&
			node.type === "VariableDeclaration" &&
			node.kind === "var" &&
			node.declarations
		) {
			const isLoopHeader =
				parent !== null &&
				((parent.type === "ForStatement" && parent["init"] === node) ||
					((parent.type === "ForInStatement" ||
						parent.type === "ForOfStatement") &&
						parent["left"] === node));
			const firstDeclarator = node.declarations[0];
			if (isLoopHeader && firstDeclarator)
				edits.push({
					start: node.start,
					end: firstDeclarator.start,
					text: "",
				});
			else rewriteVarDeclaration(node, edits);
		}
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) {
				for (const item of value) if (isSyntax(item)) visit(item, node, next);
			} else if (isSyntax(value)) visit(value, node, next);
		}
	}
}

function rewriteVarDeclaration(node: Syntax, edits: Edit[]): void {
	const declarators = node.declarations ?? [];
	edits.push({
		start: node.start,
		end: node.start + (node.kind?.length ?? 3),
		text: `void${declarators.length === 1 ? "" : " ("}`,
	});
	for (const declarator of declarators) {
		if (declarator["init"]) {
			edits.push({ start: declarator.start, end: declarator.start, text: "(" });
			edits.push({ start: declarator.end, end: declarator.end, text: ")" });
		} else
			edits.push({
				start: declarator.start,
				end: declarator.end,
				text: "(void 0)",
			});
	}
	if (declarators.length !== 1) {
		const last = declarators[declarators.length - 1];
		if (last) edits.push({ start: last.end, end: last.end, text: ")" });
	}
}

function declaredEarly(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"name" in error &&
		error.name === "SyntaxError" &&
		"message" in error &&
		typeof error.message === "string" &&
		error.message.includes("already been declared")
	);
}

function scriptBindings(program: Syntax, source: string): VmBindings {
	const lexical: string[] = [];
	const functions: string[] = [];
	for (const statement of statements(program)) {
		if (statement.type === "FunctionDeclaration")
			functions.push(...namesIn(statement["id"]));
		else if (statement.type === "ClassDeclaration")
			lexical.push(...namesIn(statement["id"]));
		else if (
			statement.type === "VariableDeclaration" &&
			(statement.kind === "let" || statement.kind === "const")
		) {
			for (const declarator of statement.declarations ?? [])
				lexical.push(...namesIn(declarator["id"]));
		}
	}
	const vars: string[] = [];
	if (source.includes("var")) {
		walk(program, 0, (node, depth) => {
			if (
				depth === 0 &&
				node.type === "VariableDeclaration" &&
				node.kind === "var"
			) {
				for (const declarator of node.declarations ?? [])
					vars.push(...namesIn(declarator["id"]));
			}
		});
	}
	return { lexical, vars: unique(vars), functions };
}

function containsAwait(node: Syntax): boolean {
	let found = false;
	const scan = (current: Syntax, depth: number): void => {
		if (found) return;
		if (
			depth === 0 &&
			(current.type === "AwaitExpression" ||
				(current.type === "ForOfStatement" && current.await === true))
		) {
			found = true;
			return;
		}
		const next = FUNCTION.has(current.type) ? depth + 1 : depth;
		for (const key in current) {
			if (
				key === "type" ||
				key === "start" ||
				key === "end" ||
				key === "loc" ||
				key === "range" ||
				key === "raw"
			)
				continue;
			const value = current[key];
			if (Array.isArray(value)) {
				for (let i = 0; i < value.length && !found; i++) {
					const item = value[i];
					if (isSyntax(item)) scan(item, next);
				}
			} else if (isSyntax(value)) {
				scan(value, next);
			}
		}
	};
	scan(node, 0);
	return found;
}

function statements(program: Syntax): Syntax[] {
	const body = program["body"];
	return Array.isArray(body) ? body.filter(isSyntax) : [];
}

function namesIn(pattern: unknown): string[] {
	if (!isSyntax(pattern)) return [];
	if (pattern.type === "Identifier" && pattern["name"])
		return [String(pattern["name"])];
	if (pattern.type === "RestElement") return namesIn(pattern["argument"]);
	if (pattern.type === "AssignmentPattern") return namesIn(pattern["left"]);
	if (
		pattern.type === "ObjectPattern" &&
		Array.isArray(pattern["properties"])
	) {
		return pattern["properties"].flatMap((property) =>
			isSyntax(property) && property.type === "Property"
				? namesIn(property["value"])
				: namesIn(property),
		);
	}
	if (pattern.type === "ArrayPattern" && Array.isArray(pattern["elements"]))
		return pattern["elements"].flatMap(namesIn);
	return [];
}

function walk(
	node: Syntax,
	depth: number,
	visit: (node: Syntax, depth: number) => void,
): void {
	visit(node, depth);
	const next = FUNCTION.has(node.type) ? depth + 1 : depth;
	for (const key in node) {
		if (
			key === "type" ||
			key === "start" ||
			key === "end" ||
			key === "loc" ||
			key === "range" ||
			key === "raw"
		)
			continue;
		const value = node[key];
		if (Array.isArray(value)) {
			for (let i = 0; i < value.length; i++) {
				const item = value[i];
				if (isSyntax(item)) walk(item, next, visit);
			}
		} else if (isSyntax(value)) walk(value, next, visit);
	}
}

function apply(source: string, edits: Edit[]): string {
	if (edits.length === 0) return source;
	const sorted = [...edits].sort(
		(left, right) => left.start - right.start || left.end - right.end,
	);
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

function slice(node: Syntax, source: string): string {
	return source.slice(node.start, node.end);
}

function unique(names: string[]): string[] {
	return [...new Set(names)];
}

function noBindings(): VmBindings {
	return { lexical: [], vars: [], functions: [] };
}

function isSyntax(value: unknown): value is Syntax {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof value.type === "string"
	);
}
