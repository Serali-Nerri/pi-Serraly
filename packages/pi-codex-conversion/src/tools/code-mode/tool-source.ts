import { isCodeModeToolListed } from "./execution-prompt.js";
import { codeModeGlobalName } from "./tool-identity.ts";
import type { CodeModeToolDefinition } from "./types.js";

export function scopeAllToolsToListed(
	source: string,
	tools: CodeModeToolDefinition[],
): string {
	const unlisted = tools
		.filter((tool) => !isCodeModeToolListed(tool))
		.map((tool) => codeModeGlobalName(tool.name));
	if (unlisted.length === 0) return source;
	return `globalThis.ALL_TOOLS=globalThis.ALL_TOOLS.filter(({name})=>!${JSON.stringify(unlisted)}.includes(name));${source}`;
}

const toolYieldPatterns = new Map<
	string,
	{ direct: RegExp; bracket: RegExp }
>();

function getToolYieldPatterns(globalName: string): {
	direct: RegExp;
	bracket: RegExp;
} {
	let entry = toolYieldPatterns.get(globalName);
	if (!entry) {
		const name = escapeRegExp(globalName);
		entry = {
			direct: new RegExp(`\\btools\\s*\\.\\s*${name}(?![a-zA-Z0-9_$])\\s*\\(`),
			bracket: new RegExp(
				`\\btools\\s*\\[\\s*(["'])${name}\\1\\s*\\]\\s*\\(`,
				"g",
			),
		};
		if (toolYieldPatterns.size >= 1024) toolYieldPatterns.clear();
		toolYieldPatterns.set(globalName, entry);
	}
	return entry;
}

export function directToolYieldTime(
	code: string,
	tools: CodeModeToolDefinition[],
): number | null {
	if (!code.includes("tools")) return null;
	let yieldTools: CodeModeToolDefinition[] | undefined;
	for (let i = 0; i < tools.length; i++) {
		const tool = tools[i]!;
		if (tool.yieldTimeMs !== undefined) {
			if (!yieldTools) yieldTools = [];
			yieldTools.push(tool);
		}
	}
	if (!yieldTools) return null;
	const executableCode = maskJavaScriptCommentsAndStrings(code);
	let forced: number | undefined;
	for (const tool of yieldTools) {
		const { direct, bracket } = getToolYieldPatterns(
			codeModeGlobalName(tool.name),
		);
		if (
			!direct.test(executableCode) &&
			!hasExecutableBracketReference(code, executableCode, bracket)
		)
			continue;
		forced =
			forced === undefined
				? tool.yieldTimeMs!
				: Math.max(forced, tool.yieldTimeMs!);
	}
	return forced ?? null;
}

function hasExecutableBracketReference(
	code: string,
	executableCode: string,
	pattern: RegExp,
): boolean {
	for (const match of code.matchAll(pattern)) {
		if (
			match.index !== undefined &&
			executableCode.slice(match.index, match.index + 5) === "tools"
		)
			return true;
	}
	return false;
}

function maskJavaScriptCommentsAndStrings(code: string): string {
	const output = code.split("");
	let state:
		| "code"
		| "line-comment"
		| "block-comment"
		| "string"
		| "regex"
		| "template" = "code";
	let quote = "";
	let regexClass = false;
	let templateExpressionDepth: number | undefined;
	const templateReturnDepths: Array<number | undefined> = [];
	for (let index = 0; index < code.length; index += 1) {
		const current = code[index]!;
		const next = code[index + 1];
		if (state === "template") {
			output[index] = current === "\n" || current === "\r" ? current : " ";
			if (current === "\\") {
				if (next !== undefined) output[index + 1] = " ";
				index += 1;
			} else if (current === "$" && next === "{") {
				output[index + 1] = " ";
				templateExpressionDepth = 1;
				state = "code";
				index += 1;
			} else if (current === "`") {
				templateExpressionDepth = templateReturnDepths.pop();
				state = "code";
			}
			continue;
		}
		if (state === "code") {
			if (templateExpressionDepth !== undefined && current === "{") {
				templateExpressionDepth += 1;
			} else if (templateExpressionDepth !== undefined && current === "}") {
				templateExpressionDepth -= 1;
				if (templateExpressionDepth === 0) {
					output[index] = " ";
					templateExpressionDepth = undefined;
					state = "template";
				}
			} else if (current === "/" && next === "/") {
				output[index] = output[index + 1] = " ";
				state = "line-comment";
				index += 1;
			} else if (current === "/" && next === "*") {
				output[index] = output[index + 1] = " ";
				state = "block-comment";
				index += 1;
			} else if (current === "/" && isRegexLiteralStart(code, index)) {
				output[index] = " ";
				regexClass = false;
				state = "regex";
			} else if (current === '"' || current === "'") {
				output[index] = " ";
				quote = current;
				state = "string";
			} else if (current === "`") {
				output[index] = " ";
				templateReturnDepths.push(templateExpressionDepth);
				templateExpressionDepth = undefined;
				state = "template";
			}
			continue;
		}
		if (state === "line-comment") {
			if (current === "\n" || current === "\r") state = "code";
			else output[index] = " ";
			continue;
		}
		if (state === "regex") {
			output[index] = current === "\n" || current === "\r" ? current : " ";
			if (current === "\\") {
				if (next !== undefined) output[index + 1] = " ";
				index += 1;
			} else if (current === "[") regexClass = true;
			else if (current === "]") regexClass = false;
			else if (current === "/" && !regexClass) state = "code";
			continue;
		}
		output[index] = current === "\n" || current === "\r" ? current : " ";
		if (state === "block-comment") {
			if (current === "*" && next === "/") {
				output[index + 1] = " ";
				state = "code";
				index += 1;
			}
			continue;
		}
		if (current === "\\") {
			if (next !== undefined) output[index + 1] = " ";
			index += 1;
		} else if (current === quote) {
			state = "code";
			quote = "";
		}
	}
	return output.join("");
}

const REGEX_PREV_KEYWORDS = new Set([
	"return",
	"throw",
	"case",
	"delete",
	"void",
	"typeof",
	"instanceof",
	"in",
	"of",
	"yield",
	"await",
	"else",
	"do",
]);

function isRegexLiteralStart(code: string, index: number): boolean {
	let pos = index - 1;
	while (pos >= 0) {
		const ch = code.charCodeAt(pos);
		if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13 && ch !== 160) break;
		pos--;
	}
	if (pos < 0) return true;
	const last = code[pos]!;
	if ("([{:;,=!?&|+-*%^~<>".includes(last)) return true;
	let start = pos;
	while (start >= 0 && /[\w$]/.test(code[start]!)) start--;
	if (start === pos) return false;
	return REGEX_PREV_KEYWORDS.has(code.slice(start + 1, pos + 1));
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
