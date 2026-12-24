import { existsSync, realpathSync } from "node:fs";
import { glob } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as ts from "typescript/unstable/ast";
import { parseSources } from "./typescript-ast.mjs";
import { runIsolated, workspaceGlobs } from "./workspace.mjs";

const readCalls = new Set([
	"fs.readFile",
	"fs.readFileSync",
	"fs.createReadStream",
	"fs.promises.readFile",
	"Bun.file",
]);
const modules = new Map([
	["fs", "fs"],
	["fs/promises", "fs.promises"],
	["path", "path"],
	["url", "url"],
]);
const maxConstHops = 8;
const testDirectories = [
	"test",
	...workspaceGlobs.map((glob) => glob + "/test*"),
	"skills/pstack/skills/*/scripts/test",
];
const prunedDirectories = new Set(["node_modules", "dist", "vendor"]);
const workspaceSource =
	/^(?:(?:pi\/(?:extensions|bundles)|skills)\/[^/]+\/src|(?:pi\/)?shared|roam\/plugins\/[^/]+\/(?!test(?:s)?\/).+\.[cm]?[jt]sx?$)(?:\/|$)/;

function skipDirectory(name) {
	return name.startsWith(".") || prunedDirectories.has(name);
}

function repoPath(rootDir, path) {
	return relative(rootDir, path).split(sep).join("/");
}

function isConst(node) {
	return (node.parent.flags & ts.NodeFlags.Const) !== 0;
}

function localBindings(source) {
	const scopes = new WeakMap();
	function index(node, bindings) {
		if (ts.isFunctionDeclaration(node) && node.name)
			bindings.set(node.name.text, node);
		if (
			ts.isSourceFile(node) ||
			ts.isBlock(node) ||
			ts.isFunctionLikeDeclaration(node) ||
			ts.isForStatement(node) ||
			ts.isForInStatement(node) ||
			ts.isForOfStatement(node) ||
			ts.isCatchClause(node)
		) {
			bindings = new Map();
			scopes.set(node, bindings);
		}
		if (
			ts.isImportDeclaration(node) &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			const from = modules.get(node.moduleSpecifier.text.replace(/^node:/, ""));
			const clause = node.importClause;
			if (clause?.name) bindings.set(clause.name.text, from ?? null);
			if (clause?.namedBindings) {
				if (ts.isNamespaceImport(clause.namedBindings)) {
					bindings.set(clause.namedBindings.name.text, from ?? null);
				} else {
					for (const { name, propertyName } of clause.namedBindings.elements)
						bindings.set(
							name.text,
							from ? `${from}.${(propertyName ?? name).text}` : null,
						);
				}
			}
		} else if (ts.isVariableOrParameterDeclaration(node)) {
			if (ts.isIdentifier(node.name)) {
				bindings.set(node.name.text, node);
			} else if (ts.isObjectBindingPattern(node.name)) {
				for (const element of node.name.elements) {
					if (ts.isIdentifier(element.name))
						bindings.set(element.name.text, element);
				}
			}
		}
		node.forEachChild((child) => index(child, bindings));
	}
	index(source, new Map());
	return (identifier) => {
		for (let at = identifier.parent; at; at = at.parent) {
			const bindings = scopes.get(at);
			if (bindings?.has(identifier.text)) return bindings.get(identifier.text);
		}
	};
}

function filePath(url) {
	try {
		return fileURLToPath(url);
	} catch {
		// A non-file URL or one Node cannot map to a local path is outside this check.
		return undefined;
	}
}

function findSourceReads(source, rootDir, testPath) {
	const lookup = localBindings(source);
	const skillRunner = /^(skills\/pstack\/skills\/[^/]+\/scripts)\/test\//.exec(
		testPath,
	)?.[1];
	const packageDir =
		/^(?:pi\/(?:extensions|bundles)|roam\/plugins|skills)\/[^/]+/.exec(
			testPath,
		)?.[0];
	const cwd = join(rootDir, skillRunner ?? packageDir ?? "");
	const sourceDir = dirname(source.fileName);
	const sourceUrl = pathToFileURL(source.fileName).href;
	const violations = [];

	function builtIn(node, constHops = maxConstHops) {
		if (ts.isIdentifier(node)) {
			const binding = lookup(node);
			if (typeof binding === "string") return binding;
			if (binding === undefined && (node.text === "Bun" || node.text === "URL"))
				return node.text;
			if (!binding || constHops === 0) return undefined;
			if (
				ts.isVariableDeclaration(binding) &&
				isConst(binding) &&
				binding.initializer
			)
				return builtIn(binding.initializer, constHops - 1);
			if (ts.isBindingElement(binding) && !binding.dotDotDotToken) {
				const declaration = binding.parent.parent;
				const property = binding.propertyName ?? binding.name;
				if (
					ts.isVariableDeclaration(declaration) &&
					isConst(declaration) &&
					declaration.initializer &&
					(ts.isIdentifier(property) || ts.isStringLiteral(property))
				) {
					const owner = builtIn(declaration.initializer, constHops - 1);
					if (owner) return `${owner}.${property.text}`;
				}
			}
		} else if (ts.isPropertyAccessExpression(node)) {
			const owner = builtIn(node.expression, constHops);
			if (owner) return `${owner}.${node.name.text}`;
		} else if (
			ts.isElementAccessExpression(node) &&
			ts.isStringLiteral(node.argumentExpression)
		) {
			const owner = builtIn(node.expression, constHops);
			if (owner) return `${owner}.${node.argumentExpression.text}`;
		} else if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === "require" &&
			lookup(node.expression) === undefined &&
			node.arguments.length === 1 &&
			ts.isStringLiteral(node.arguments[0])
		) {
			return modules.get(node.arguments[0].text.replace(/^node:/, ""));
		}
	}

	// Resolve literals, local constants and simple one-return path helpers,
	// not arbitrary calls or values that depend on test execution.
	function value(
		node,
		parameters,
		allowHelper = true,
		depth = 12,
		constHops = maxConstHops,
	) {
		if (!node || depth === 0) return undefined;
		const inner = (expression) =>
			value(expression, parameters, allowHelper, depth - 1, constHops);
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
			return node.text;
		if (
			ts.isParenthesizedExpression(node) ||
			ts.isAsExpression(node) ||
			ts.isTypeAssertion(node) ||
			ts.isNonNullExpression(node)
		)
			return inner(node.expression);
		if (
			ts.isBinaryExpression(node) &&
			node.operatorToken.kind === ts.SyntaxKind.PlusToken
		) {
			const left = inner(node.left);
			const right = inner(node.right);
			if (typeof left === "string" && typeof right === "string")
				return left + right;
			return undefined;
		}
		if (ts.isTemplateExpression(node)) {
			let text = node.head.text;
			for (const span of node.templateSpans) {
				const part = inner(span.expression);
				if (typeof part !== "string") return undefined;
				text += part + span.literal.text;
			}
			return text;
		}
		if (ts.isIdentifier(node)) {
			const binding = lookup(node);
			if (binding === undefined) {
				if (node.text === "__dirname") return sourceDir;
				if (node.text === "__filename") return source.fileName;
			}
			if (binding && typeof binding !== "string") {
				if (ts.isParameterDeclaration(binding)) return parameters?.get(binding);
				if (
					ts.isVariableDeclaration(binding) &&
					isConst(binding) &&
					constHops > 0
				)
					return value(
						binding.initializer,
						parameters,
						allowHelper,
						depth,
						constHops - 1,
					);
			}
		}
		if (
			ts.isPropertyAccessExpression(node) &&
			ts.isMetaProperty(node.expression) &&
			node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
		) {
			if (node.name.text === "dirname") return sourceDir;
			if (node.name.text === "filename") return source.fileName;
			if (node.name.text === "url") return sourceUrl;
		}
		if (!ts.isCallExpression(node) && !ts.isNewExpression(node))
			return undefined;
		const args = (node.arguments ?? []).map(inner);
		const target = builtIn(node.expression);
		if (ts.isNewExpression(node)) {
			if (
				(target === "URL" || target === "url.URL") &&
				typeof args[0] === "string" &&
				args.every((part) => part !== undefined) &&
				URL.canParse(args[0], args[1])
			)
				return new URL(args[0], args[1]);
			return undefined;
		}
		if (target === "url.fileURLToPath" && args[0] !== undefined)
			return filePath(args[0]);
		if (args.every((part) => typeof part === "string")) {
			if (target === "path.join") return join(...args);
			if (target === "path.resolve") return resolve(cwd, ...args);
			if (target === "path.dirname" && args.length === 1)
				return dirname(args[0]);
		}
		if (!allowHelper || !ts.isIdentifier(node.expression)) return undefined;
		const binding = lookup(node.expression);
		if (!binding || typeof binding === "string") return undefined;
		let helper = binding;
		if (ts.isVariableDeclaration(binding) && isConst(binding))
			helper = binding.initializer;
		if (
			!helper ||
			!(
				ts.isFunctionDeclaration(helper) ||
				ts.isArrowFunction(helper) ||
				ts.isFunctionExpression(helper)
			) ||
			!helper.body
		)
			return undefined;
		const body = helper.body;
		let returned = body;
		if (ts.isBlock(body)) {
			if (
				body.statements.length !== 1 ||
				!ts.isReturnStatement(body.statements[0])
			)
				return undefined;
			returned = body.statements[0].expression;
		}
		const argumentsByParameter = new Map(
			helper.parameters.map((parameter, index) => [parameter, args[index]]),
		);
		return value(returned, argumentsByParameter, false, depth - 1, constHops);
	}

	function sourceTarget(path) {
		const absolute = resolve(cwd, path);
		const target = repoPath(rootDir, absolute);
		if (workspaceSource.test(target)) return target;
		if (!target.split("/").includes("node_modules")) return undefined;
		// A registry copy in node_modules still resolves outside workspace source.
		try {
			const linked = repoPath(rootDir, realpathSync(absolute));
			if (workspaceSource.test(linked)) return linked;
		} catch (error) {
			if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
		}
	}

	function visit(node) {
		if (ts.isCallExpression(node) && readCalls.has(builtIn(node.expression))) {
			const argument = value(node.arguments[0]);
			const path = argument instanceof URL ? filePath(argument) : argument;
			const target = path === undefined ? undefined : sourceTarget(path);
			if (target) {
				const { line, character } = source.getLineAndCharacterOfPosition(
					node.getStart(),
				);
				violations.push(
					`${testPath}:${line + 1}:${character + 1}: reads workspace source ${target}`,
				);
			}
		}
		node.forEachChild(visit);
	}
	visit(source);
	return violations;
}

export async function discoverTestPaths(rootDir) {
	let paths = [];
	if (existsSync(join(rootDir, ".git"))) {
		const { stdout } = await runIsolated(
			"git",
			[
				"ls-files",
				"--cached",
				"--deduplicate",
				"-z",
				"--",
				...testDirectories.map((dir) => `:(glob)${dir}/**/*`),
			],
			{ cwd: rootDir },
		);
		paths = stdout.split("\0");
	} else {
		// Git's wildmatch includes dotfiles; fs.glob needs an explicit alternative.
		const entries = glob(
			testDirectories.map((dir) => `${dir}/**/{*,.*}`),
			{
				cwd: rootDir,
				withFileTypes: true,
				exclude: (entry) => entry.isDirectory() && skipDirectory(entry.name),
			},
		);
		for await (const entry of entries) {
			if (entry.isFile() || entry.isSymbolicLink())
				paths.push(repoPath(rootDir, join(entry.parentPath, entry.name)));
		}
	}
	return paths
		.filter(
			(path) =>
				/\.(?:[mc]?[jt]s|[jt]sx)$/.test(path) &&
				!path.split("/").slice(0, -1).some(skipDirectory),
		)
		.sort();
}

export async function checkNoTestSourceReads({ rootDir }) {
	const canonicalRoot = realpathSync(rootDir);
	const paths = await discoverTestPaths(canonicalRoot);
	const sources = paths.length
		? await parseSources(paths.map((path) => join(canonicalRoot, path)))
		: [];
	const violations = sources.flatMap((source, index) =>
		findSourceReads(source, canonicalRoot, paths[index]),
	);
	if (violations.length)
		throw new Error(
			violations.join("\n") +
				"\nAssert behavior through package entrypoints or the runtime; put source graph checks in static tooling.",
		);
	return paths.length;
}
