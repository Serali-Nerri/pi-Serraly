import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	normalizeServerUrl,
	resolveCommsClientConnection,
} from "@howaboua/agent-comms-core/client-config";
import {
	COMMS_SETTINGS_FILE,
	isSettingsObject as object,
	readSettingsFile,
	settingsPath,
	writeSettingsFile as writeDocument,
} from "../settings-file.js";

export type BoardScope = "session" | "folder" | "global";
export type BoardMode = "off" | "on" | "server";
/** The Board is on, in a file on this machine, until someone chooses otherwise. */
export const RECOMMENDED_BOARD_MODE: BoardMode = "on";
export interface BoardServerConfig {
	url: string;
	token?: string;
	boardId?: string;
}

function readDocument(path: string): Record<string, unknown> {
	const value = readSettingsFile(path) ?? {};
	if (value["board"] !== undefined && !object(value["board"]))
		throw new Error(`${path}: board must be an object`);
	return value;
}

function readMode(
	path: string,
	scope: "folder" | "global",
	document = readDocument(path),
): BoardMode | undefined {
	const board = object(document["board"]) ? document["board"] : {};
	const field = scope === "global" ? "enabledGlobally" : "enabled";
	const wrongField = scope === "global" ? "enabled" : "enabledGlobally";
	if (wrongField in board)
		throw new Error(`${path}: use board.${field} for ${scope} enablement`);
	const value = board[field];
	if (value !== undefined && typeof value !== "boolean")
		throw new Error(`${path}: board.${field} must be a boolean`);
	const mode = board["mode"];
	if (
		mode !== undefined &&
		mode !== "off" &&
		mode !== "on" &&
		mode !== "server"
	)
		throw new Error(`${path}: board.mode must be off, on or server`);
	if (mode !== undefined) return mode;
	return value === undefined ? undefined : value ? "on" : "off";
}

function readServer(
	path: string,
	document = readDocument(path),
): BoardServerConfig | undefined {
	const board = object(document["board"]) ? document["board"] : {};
	const server = board["server"];
	if (server === undefined) return undefined;
	if (!object(server) || typeof server["url"] !== "string" || !server["url"])
		throw new Error(`${path}: board.server.url must be a nonempty string`);
	const token = server["token"];
	if (token !== undefined && typeof token !== "string")
		throw new Error(`${path}: board.server.token must be a string`);
	const boardId = server["boardId"];
	if (boardId !== undefined && typeof boardId !== "string")
		throw new Error(`${path}: board.server.boardId must be a string`);
	return {
		url: normalizeServerUrl(server["url"]),
		...(token ? { token } : {}),
		...(boardId ? { boardId } : {}),
	};
}

function boardConfigPaths(folder: string, filename = COMMS_SETTINGS_FILE) {
	const global = settingsPath(getAgentDir(), filename);
	const local = settingsPath(resolve(folder, ".pi"), filename);
	return {
		global,
		// The global config is never also a folder config.
		folder: local === global ? undefined : local,
	};
}

interface FileStatKey {
	exists: boolean;
	mtimeMs: number;
	size: number;
	ino: number;
	dev: number;
}

type BoardConfigResult = {
	paths: { global: string; folder: string | undefined };
	folder: boolean | undefined;
	folderMode: BoardMode | undefined;
	global: boolean;
	globalMode: BoardMode;
	server: BoardServerConfig | undefined;
};

interface CachedBoardConfig {
	globalFile: string;
	folderFile: string;
	globalStat: FileStatKey;
	folderStat: FileStatKey;
	result: BoardConfigResult;
}

const boardConfigCache = new Map<string, CachedBoardConfig>();
const MAX_BOARD_CONFIG_CACHE = 32;

function statFile(path: string): FileStatKey {
	try {
		const info = statSync(path);
		return {
			exists: true,
			mtimeMs: info.mtimeMs,
			size: info.size,
			ino: info.ino,
			dev: info.dev,
		};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return { exists: false, mtimeMs: 0, size: 0, ino: 0, dev: 0 };
		}
		throw error;
	}
}

function sameStat(a: FileStatKey, b: FileStatKey): boolean {
	return (
		a.exists === b.exists &&
		a.mtimeMs === b.mtimeMs &&
		a.size === b.size &&
		a.ino === b.ino &&
		a.dev === b.dev
	);
}

function cloneBoardConfig(value: BoardConfigResult): BoardConfigResult {
	return {
		...value,
		paths: { ...value.paths },
		server: value.server ? { ...value.server } : undefined,
	};
}

function invalidateBoardConfigCache(): void {
	boardConfigCache.clear();
}

export function readBoardConfig(folder: string): BoardConfigResult {
	const resolvedFolder = resolve(folder);
	const globalFile = join(getAgentDir(), COMMS_SETTINGS_FILE);
	const folderFile = join(resolve(resolvedFolder, ".pi"), COMMS_SETTINGS_FILE);
	const globalStat = statFile(globalFile);
	const folderStat =
		folderFile === globalFile ? globalStat : statFile(folderFile);
	const cached = boardConfigCache.get(resolvedFolder);
	if (
		cached &&
		cached.globalFile === globalFile &&
		cached.folderFile === folderFile &&
		sameStat(cached.globalStat, globalStat) &&
		sameStat(cached.folderStat, folderStat)
	) {
		return cloneBoardConfig(cached.result);
	}
	const paths = boardConfigPaths(resolvedFolder);
	const globalDoc = globalStat.exists ? readDocument(paths.global) : {};
	const globalMode =
		readMode(paths.global, "global", globalDoc) ?? RECOMMENDED_BOARD_MODE;
	const folderDoc = paths.folder
		? folderStat.exists
			? readDocument(paths.folder)
			: {}
		: undefined;
	const folderMode =
		paths.folder && folderDoc
			? readMode(paths.folder, "folder", folderDoc)
			: undefined;
	const result: BoardConfigResult = {
		paths,
		folder: folderMode === undefined ? undefined : folderMode !== "off",
		folderMode,
		global: globalMode !== "off",
		globalMode,
		server:
			(paths.folder && folderDoc
				? readServer(paths.folder, folderDoc)
				: undefined) ?? readServer(paths.global, globalDoc),
	};
	if (boardConfigCache.size >= MAX_BOARD_CONFIG_CACHE) boardConfigCache.clear();
	boardConfigCache.set(resolvedFolder, {
		globalFile,
		folderFile,
		globalStat,
		folderStat,
		result,
	});
	return cloneBoardConfig(result);
}

export function resolvePiBoardServer(
	folder: string,
): BoardServerConfig | undefined {
	const configured = readBoardConfig(folder).server;
	if (configured) return configured;
	const client = resolveCommsClientConnection();
	if (!client) return undefined;
	return {
		url: client.url,
		...(client.token ? { token: client.token } : {}),
		...(client.boardId ? { boardId: client.boardId } : {}),
	};
}

export function writeBoardModeConfig(
	folder: string,
	scope: "folder" | "global",
	mode: BoardMode,
) {
	const path = boardConfigPaths(folder)[scope];
	if (!path)
		throw new Error(
			"This folder's config is the global config; use a session override instead",
		);
	readMode(path, scope);
	const document = readDocument(path);
	const board = object(document["board"]) ? { ...document["board"] } : {};
	const field = scope === "global" ? "enabledGlobally" : "enabled";
	board[field] = mode !== "off";
	board["mode"] = mode;
	document["board"] = board;
	writeDocument(path, document);
	invalidateBoardConfigCache();
}

export type BoardSummarySelection = "luna" | "custom";
export type BoardSummaryModel = {
	provider: string;
	model: string;
	reasoning: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
};

const LUNA_SUMMARY_MODEL: BoardSummaryModel = {
	provider: "openai-codex",
	model: "gpt-6-luna",
	reasoning: "high",
};

export function readBoardSummaryConfig(folder: string) {
	const path = boardConfigPaths(folder).global;
	const document = readDocument(path);
	const board = object(document["board"]) ? document["board"] : {};
	const summary = board["summary"];
	if (summary !== undefined && !object(summary))
		throw new Error(`${path}: board.summary must be an object`);
	const automatic = summary?.["automatic"] ?? false;
	if (typeof automatic !== "boolean")
		throw new Error(`${path}: board.summary.automatic must be true or false`);
	const selection = summary?.["selection"] ?? "luna";
	if (selection !== "luna" && selection !== "custom")
		throw new Error(`${path}: board.summary.selection must be luna or custom`);
	return { path, automatic, selection, custom: summary?.["custom"] };
}

function customSummaryModel(value: unknown, path: string): BoardSummaryModel {
	const instruction = `Edit board.summary.custom in ${path}: set provider, model and reasoning (off|minimal|low|medium|high|xhigh|max)`;
	if (!object(value)) throw new Error(instruction);
	const { provider, model, reasoning } = value;
	if (
		typeof provider !== "string" ||
		!provider.trim() ||
		typeof model !== "string" ||
		!model.trim() ||
		(reasoning !== "off" &&
			reasoning !== "minimal" &&
			reasoning !== "low" &&
			reasoning !== "medium" &&
			reasoning !== "high" &&
			reasoning !== "xhigh" &&
			reasoning !== "max")
	)
		throw new Error(instruction);
	return { provider, model, reasoning };
}

export function resolveBoardSummaryModel(folder: string): BoardSummaryModel {
	const config = readBoardSummaryConfig(folder);
	return config.selection === "luna"
		? { ...LUNA_SUMMARY_MODEL }
		: customSummaryModel(config.custom, config.path);
}

export function writeBoardSummarySelection(
	folder: string,
	selection: BoardSummarySelection,
) {
	const config = readBoardSummaryConfig(folder);
	const document = readDocument(config.path);
	const board = object(document["board"]) ? { ...document["board"] } : {};
	const summary = object(board["summary"]) ? { ...board["summary"] } : {};
	summary["luna"] = {
		...(object(summary["luna"]) ? summary["luna"] : {}),
		...LUNA_SUMMARY_MODEL,
	};
	if (summary["custom"] === undefined)
		summary["custom"] = { provider: "", model: "", reasoning: "high" };
	summary["selection"] = selection;
	board["summary"] = summary;
	document["board"] = board;
	writeDocument(config.path, document);
	invalidateBoardConfigCache();
}

export function writeBoardSummaryAutomatic(folder: string, automatic: boolean) {
	const config = readBoardSummaryConfig(folder);
	const document = readDocument(config.path);
	const board = object(document["board"]) ? { ...document["board"] } : {};
	const summary = object(board["summary"]) ? { ...board["summary"] } : {};
	summary["automatic"] = automatic;
	board["summary"] = summary;
	document["board"] = board;
	writeDocument(config.path, document);
	invalidateBoardConfigCache();
}
