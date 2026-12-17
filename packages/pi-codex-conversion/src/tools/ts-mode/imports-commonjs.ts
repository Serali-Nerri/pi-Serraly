import { dirname } from "node:path";
import type { API } from "tsrs/async";
import type { CallExpression, Node, StringLiteral } from "tsrs/ast";
import { applyEdits } from "./compiler-ast.ts";
import type { TsRuntime } from "./runtime.ts";

function wrapCommonJsModule(path: string, rewritten: string): string {
	const body = rewritten.replace(/^#![^\n]*/, "");
	// Match Node's wrapper arguments without inserting declarations into user scope or moving strict directives.
	return `(function(exports, require, module, __filename, __dirname) {\n${body}\n}).call(exports, exports, require("node:module").createRequire(${JSON.stringify(path)}), module, ${JSON.stringify(path)}, ${JSON.stringify(dirname(path))});\n`;
}

/** Preserve CommonJS source scope while compiling literal relative TypeScript dependencies. */
export async function relocateCommonJsModule(
	api: API,
	runtime: TsRuntime,
	path: string,
	source: string,
	resolveRequire: (specifier: string) => Promise<string>,
): Promise<string> {
	if (!source.includes("require")) return wrapCommonJsModule(path, source);
	const snapshot = await api.createSnapshot({
		fileSystem: runtime.fs.createFileSystemLayer([[path, source]]),
		createPrograms: [
			{
				rootFiles: [path],
				compilerOptions: {
					noLib: true,
					noResolve: true,
					types: [],
					module: runtime.api.ModuleKind.NodeNext,
					moduleResolution: runtime.api.ModuleResolutionKind.NodeNext,
				},
			},
		],
	});
	try {
		const program = snapshot.operation.createdPrograms?.[0];
		const file = await program?.getSourceFile(path);
		if (!program || !file)
			throw new Error(
				`TypeScript could not resolve require bindings in ${path}`,
			);
		const { isCallExpression, isIdentifier, isStringLiteral } = runtime.ast;
		const calls: { call: CallExpression; argument: StringLiteral }[] = [];
		function walk(node: Node): void {
			if (
				isCallExpression(node) &&
				isIdentifier(node.expression) &&
				node.expression.text === "require"
			) {
				const argument = node.arguments[0];
				if (
					argument &&
					isStringLiteral(argument) &&
					/^\.{1,2}\//.test(argument.text)
				)
					calls.push({ call: node, argument });
			}
			node.forEachChild(walk);
		}
		walk(file);
		if (calls.length === 0) return wrapCommonJsModule(path, source);
		const symbols = await program
			.getProject()
			.checker.getSymbolAtLocation(calls.map(({ call }) => call.expression));
		const edits: { start: number; end: number; text: string }[] = [];
		for (const [index, { argument }] of calls.entries()) {
			const symbol = symbols[index];
			// A local declaration owns this call's arguments, including hoisted and destructured bindings.
			if (symbol?.declarations.length) continue;
			edits.push({
				start: argument.getStart(file),
				end: argument.end,
				text: JSON.stringify(await resolveRequire(argument.text)),
			});
		}
		return wrapCommonJsModule(path, applyEdits(source, edits));
	} finally {
		await snapshot.dispose();
	}
}
