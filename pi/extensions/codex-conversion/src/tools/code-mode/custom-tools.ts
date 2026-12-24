import { readdirSync, readFileSync, statSync } from "node:fs";
import {
	basename,
	dirname,
	extname,
	isAbsolute,
	join,
	resolve,
} from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { parse } from "smol-toml";
import type { CustomToolDefinition, CustomToolInputMode } from "./types.js";

export interface CustomToolDiscoveryError {
	path: string;
	message: string;
}

export interface CustomToolDiscoveryResult {
	tools: CustomToolDefinition[];
	errors: CustomToolDiscoveryError[];
}

export const CUSTOM_TOOLS_DIRNAME = "codex-conversion-custom-tools";
const TOOL_NAME_PATTERN = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
const NODE_SCRIPT_PATTERN = /\.(?:cjs|mjs|js)$/i;

export function getCustomToolsDir(agentDir: string = getAgentDir()): string {
	return join(agentDir, CUSTOM_TOOLS_DIRNAME);
}

export function getProjectCustomToolsDir(
	launchDir: string = process.cwd(),
): string {
	return join(launchDir, ".pi", CUSTOM_TOOLS_DIRNAME);
}

function requiredString(value: unknown, field: string, path: string): string {
	if (typeof value !== "string" || !value.trim())
		throw new Error(`${path}: ${field} must be a non-empty string`);
	return value.trim();
}

function optionalString(
	value: unknown,
	field: string,
	path: string,
): string | undefined {
	if (value === undefined) return undefined;
	return requiredString(value, field, path);
}

function stringArray(value: unknown, field: string, path: string): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"))
		throw new Error(`${path}: ${field} must be an array of strings`);
	return [...value];
}

function inputMode(value: unknown, path: string): CustomToolInputMode {
	if (value === undefined) return "arg";
	if (value === "arg" || value === "stdin") return value;
	throw new Error(`${path}: input must be "arg" or "stdin"`);
}

function deferLoading(value: unknown, path: string): boolean {
	if (value === undefined) return true;
	if (typeof value === "boolean") return value;
	throw new Error(`${path}: defer_loading must be a boolean`);
}

function optionalNonNegativeInteger(
	value: unknown,
	field: string,
	path: string,
): number | undefined {
	if (value === undefined) return undefined;
	if (!Number.isSafeInteger(value) || Number(value) < 0)
		throw new Error(`${path}: ${field} must be a non-negative safe integer`);
	return Number(value);
}

export function parseCustomTool(
	path: string,
	text: string,
): CustomToolDefinition {
	const name = basename(path, extname(path));
	if (!TOOL_NAME_PATTERN.test(name))
		throw new Error(
			`${path}: filename must be a JavaScript-compatible tool name`,
		);
	const value = parse(text) as Record<string, unknown>;
	const known = new Set([
		"usage",
		"description",
		"output",
		"defer_loading",
		"command",
		"args",
		"input",
		"discovery",
		"yield_time_ms",
	]);
	const unknown = Object.keys(value).filter((key) => !known.has(key));
	if (unknown.length > 0)
		throw new Error(
			`${path}: unknown field${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`,
		);
	const command = requiredString(value["command"], "command", path);
	const args = stringArray(value["args"], "args", path);
	const resolvedCommand =
		!isAbsolute(command) && (command.includes("/") || command.includes("\\"))
			? resolve(dirname(path), command)
			: command;
	const nodeScript =
		isAbsolute(resolvedCommand) && NODE_SCRIPT_PATTERN.test(resolvedCommand);
	const discovery = value["discovery"];
	if (discovery !== undefined && discovery !== "empty")
		throw new Error(`${path}: discovery must be "empty"`);
	return {
		name,
		usage: requiredString(value["usage"], "usage", path),
		description: optionalString(value["description"], "description", path),
		output: optionalString(value["output"], "output", path),
		deferLoading: deferLoading(value["defer_loading"], path),
		command: nodeScript ? process.execPath : resolvedCommand,
		args: nodeScript ? [resolvedCommand, ...args] : args,
		input: inputMode(value["input"], path),
		discovery,
		yieldTimeMs: optionalNonNegativeInteger(
			value["yield_time_ms"],
			"yield_time_ms",
			path,
		),
		sourcePath: path,
	};
}

export function discoverCustomToolsFromDirectories(
	dirs: readonly string[],
): CustomToolDiscoveryResult {
	const byName = new Map<string, CustomToolDefinition>();
	const errors: CustomToolDiscoveryError[] = [];
	for (const dir of dirs) {
		for (const path of customToolPaths(dir, errors)) {
			const name = basename(path, extname(path));
			// A project-local definition claims its name even when invalid. Never
			// silently fall back to a global tool with different behavior.
			byName.delete(name);
			const tool = loadCustomTool(path, errors);
			if (tool) byName.set(tool.name, tool);
		}
	}
	return {
		tools: [...byName.values()].sort((left, right) =>
			left.name.localeCompare(right.name),
		),
		errors,
	};
}

const dirEntriesCache = new Map<string, { mtimeMs: number; paths: string[] }>();
const parsedFileCache = new Map<
	string,
	{
		mtimeMs: number;
		size: number;
		tool: CustomToolDefinition | undefined;
		error?: CustomToolDiscoveryError;
	}
>();

function customToolPaths(
	dir: string,
	errors: CustomToolDiscoveryError[],
): string[] {
	try {
		const info = statSync(dir);
		const cached = dirEntriesCache.get(dir);
		if (cached && cached.mtimeMs === info.mtimeMs) return cached.paths;
		const paths = readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isFile() && entry.name.endsWith(".toml"))
			.sort((left, right) => left.name.localeCompare(right.name))
			.map((entry) => join(dir, entry.name));
		dirEntriesCache.set(dir, { mtimeMs: info.mtimeMs, paths });
		return paths;
	} catch (error) {
		dirEntriesCache.delete(dir);
		if (
			error &&
			typeof error === "object" &&
			"code" in error &&
			error.code === "ENOENT"
		)
			return [];
		const detail = error instanceof Error ? error.message : String(error);
		errors.push({ path: dir, message: `${dir}: ${detail}` });
		return [];
	}
}

function loadCustomTool(
	path: string,
	errors: CustomToolDiscoveryError[],
): CustomToolDefinition | undefined {
	let mtimeMs: number | undefined;
	let size: number | undefined;
	try {
		const info = statSync(path);
		mtimeMs = info.mtimeMs;
		size = info.size;
		const cached = parsedFileCache.get(path);
		if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
			if (cached.error) errors.push(cached.error);
			return cached.tool;
		}
		const tool = parseCustomTool(path, readFileSync(path, "utf8"));
		parsedFileCache.set(path, { mtimeMs, size, tool });
		return tool;
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		const message = detail.startsWith(`${path}:`)
			? detail
			: `${path}: ${detail}`;
		const name = basename(path, extname(path));
		const discoveryError: CustomToolDiscoveryError = { path, message };
		errors.push(discoveryError);
		const tool: CustomToolDefinition | undefined = TOOL_NAME_PATTERN.test(name)
			? {
					name,
					usage: "Disabled: fix this tool's TOML definition before calling it",
					description: message,
					deferLoading: true,
					command: "",
					args: [],
					input: "arg",
					sourcePath: path,
					disabledReason: message,
				}
			: undefined;
		if (mtimeMs !== undefined && size !== undefined) {
			parsedFileCache.set(path, { mtimeMs, size, tool, error: discoveryError });
		} else {
			parsedFileCache.delete(path);
		}
		return tool;
	}
}
