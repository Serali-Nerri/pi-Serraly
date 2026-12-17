import { resolve } from "node:path";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	bool,
	compile,
	lit,
	nul,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	union,
} from "@earendil-works/pi-schema";
import { type BoardMode, readBoardConfig } from "./config.js";

const nativeId = str({ pattern: "^[a-zA-Z0-9_.-]+$" });
const bindingFields = {
	protocol: lit(1),
	boardId: nativeId,
	rootSessionId: nativeId,
	sessionId: nativeId,
	agentName: str({
		pattern: "^/[a-zA-Z0-9_.-]+(?:/[a-zA-Z0-9_-]+)*$",
	}),
	parentSessionId: opt(nativeId),
	ownerFolder: str({ minLength: 1 }),
	databasePath: str({ minLength: 1 }),
	enabled: bool(),
	upstream: opt(str({ minLength: 1 })),
};
export const BindingSchema = obj(bindingFields, { open: false });
export type BoardBinding = Static<typeof BindingSchema>;
// Session journals can contain both historical paths and already migrated
// native references. Never accept a historical alias on the live transport.
const SavedBindingSchema = obj(
	{
		...bindingFields,
		legacyAgentName: opt(str({ pattern: "^/root(?:/[a-zA-Z0-9_-]+)*$" })),
	},
	{ open: false },
);
const checkSavedBinding = compile(SavedBindingSchema).check;

function savedBinding(value: unknown): BoardBinding {
	if (!checkSavedBinding(value)) throw new Error("Invalid saved board binding");
	const { legacyAgentName: _alias, ...saved } = value as Static<
		typeof SavedBindingSchema
	>;
	const owner = saved.sessionId === saved.rootSessionId;
	if (
		saved.boardId === saved.rootSessionId &&
		(owner
			? saved.agentName === "/root" && !saved.upstream && !saved.parentSessionId
			: saved.agentName.startsWith("/root/") && saved.upstream)
	)
		saved.agentName = `/${saved.sessionId}`;
	return parseBinding(saved);
}

const ChildSchema = obj(
	{
		parentSessionId: nativeId,
		binding: SavedBindingSchema,
		machine: str(),
		sessionFile: str({ minLength: 1 }),
	},
	{ open: true },
);
type BoardChild = Static<typeof ChildSchema>;
const BINDING = "shepherdr-board-binding";
const MEMBER = "shepherdr-board-member";
const CHILD = "shepherdr-board-child";
const SETTING = "shepherdr-board-setting";
const bindingSchemaValidator = compile(BindingSchema);
const childSchemaValidator = compile(ChildSchema);

const REMOVED = "shepherdr-board-removed";
const SettingSchema = obj(
	{
		sessionId: nativeId,
		enabled: union([bool(), nul()]),
		mode: opt(oneOf(["off", "on", "server"] as const)),
	},
	{ open: true },
);
const settingSchemaValidator = compile(SettingSchema);

type RootBoardSetting =
	| {
			mode: BoardMode;
			enabled: boolean;
			source: "session" | "folder" | "global default";
			error?: undefined;
	  }
	| {
			mode: "off";
			enabled: false;
			source: "invalid configuration";
			error: string;
	  };

export interface ResolvedBoardIdentity {
	binding: BoardBinding;
	mode: BoardMode;
	setting: RootBoardSetting | undefined;
}

interface SessionIdentitySnapshot {
	sessionId: string;
	ownerFolder: string;
	entriesLen: number;
	lastEntryId: string | undefined;
	savedBinding: BoardBinding | undefined;
	sessionMode: BoardMode | undefined;
}

const sessionIdentityCache = new WeakMap<object, SessionIdentitySnapshot>();

function readSessionIdentitySnapshot(
	ctx: ExtensionContext,
): SessionIdentitySnapshot {
	const sessionManager = ctx.sessionManager;
	const sessionId = sessionManager.getSessionId();
	const ownerFolder = resolve(sessionManager.getCwd());
	const entries = sessionManager.getEntries();
	const entriesLen = entries.length;
	const lastEntryId = entries.at(-1)?.id;
	const cached = sessionIdentityCache.get(sessionManager);
	if (
		cached &&
		cached.sessionId === sessionId &&
		cached.ownerFolder === ownerFolder &&
		cached.entriesLen === entriesLen &&
		cached.lastEntryId === lastEntryId
	) {
		return cached;
	}
	let saved: BoardBinding | undefined;
	let sessionMode: BoardMode | undefined;
	for (const entry of entries) {
		if (entry.type !== "custom") continue;
		if (entry.customType === BINDING) {
			const candidate = savedBinding(entry.data);
			if (candidate.sessionId === sessionId) saved = candidate;
		} else if (entry.customType === SETTING) {
			if (!settingSchemaValidator.check(entry.data))
				throw new Error("Invalid saved board setting");
			const value = entry.data as Static<typeof SettingSchema>;
			if (value.sessionId === sessionId) {
				if (value.mode !== undefined) sessionMode = value.mode;
				else if (value.enabled !== null)
					sessionMode = value.enabled ? "on" : "off";
			}
		}
	}
	const snapshot: SessionIdentitySnapshot = {
		sessionId,
		ownerFolder,
		entriesLen,
		lastEntryId,
		savedBinding: saved,
		sessionMode,
	};
	sessionIdentityCache.set(sessionManager, snapshot);
	return snapshot;
}

function resolveRootSettingFromSnapshot(
	ownerFolder: string,
	sessionMode: BoardMode | undefined,
): RootBoardSetting {
	try {
		const config = readBoardConfig(ownerFolder);
		const mode: BoardMode =
			sessionMode ?? config.folderMode ?? config.globalMode;
		return {
			mode,
			enabled: mode !== "off",
			source:
				sessionMode !== undefined
					? "session"
					: config.folderMode !== undefined
						? "folder"
						: "global default",
		};
	} catch (error) {
		return {
			mode: "off" as const,
			enabled: false,
			source: "invalid configuration",
			error: String(error),
		};
	}
}

export function saveBoardMode(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	mode: BoardMode,
) {
	pi.appendEntry(SETTING, {
		sessionId: ctx.sessionManager.getSessionId(),
		enabled: mode !== "off",
		mode,
	});
	sessionIdentityCache.delete(ctx.sessionManager);
}

export function rootBoardSetting(ctx: ExtensionContext): RootBoardSetting {
	try {
		const snapshot = readSessionIdentitySnapshot(ctx);
		return resolveRootSettingFromSnapshot(
			snapshot.ownerFolder,
			snapshot.sessionMode,
		);
	} catch (error) {
		return {
			mode: "off" as const,
			enabled: false,
			source: "invalid configuration",
			error: String(error),
		};
	}
}

export function parseBinding(value: unknown): BoardBinding {
	if (!bindingSchemaValidator.check(value))
		throw new Error("Invalid Shepherdr board binding");
	const saved = value as BoardBinding;
	assertSessionIdentity(saved.sessionId, saved.rootSessionId);
	const agentName = `/${saved.sessionId}`;
	if (saved.agentName !== agentName)
		throw new Error("Board agent reference does not match its native session");
	return { ...saved, agentName };
}

export function resolveBoardIdentity(
	ctx: ExtensionContext,
): ResolvedBoardIdentity {
	const sessionId = ctx.sessionManager.getSessionId();
	assertSessionIdentity(sessionId);
	const snapshot = readSessionIdentitySnapshot(ctx);
	const saved = snapshot.savedBinding;
	if (saved?.upstream) {
		return {
			binding: saved,
			mode: saved.enabled ? "on" : "off",
			setting: undefined,
		};
	}
	const setting = resolveRootSettingFromSnapshot(
		snapshot.ownerFolder,
		snapshot.sessionMode,
	);
	return {
		binding: {
			...(saved ?? {
				protocol: 1,
				sessionId,
				rootSessionId: sessionId,
				boardId: sessionId,
				agentName: `/${sessionId}`,
				ownerFolder: snapshot.ownerFolder,
				databasePath: resolve(
					snapshot.ownerFolder,
					".pi",
					"agent-message-board.sqlite",
				),
				enabled: false,
			}),
			enabled: setting.mode === "on",
		},
		mode: setting.mode,
		setting,
	};
}

export function boardMode(ctx: ExtensionContext): BoardMode {
	return resolveBoardIdentity(ctx).mode;
}

export function binding(ctx: ExtensionContext): BoardBinding {
	return resolveBoardIdentity(ctx).binding;
}
function assertSessionIdentity(...ids: string[]) {
	if (ids.includes("root"))
		throw new Error(
			"Pi session ID root conflicts with the legacy /root reference; start a session with another ID",
		);
}
export function saveBinding(pi: ExtensionAPI, value: BoardBinding) {
	pi.appendEntry(BINDING, value);
}
export function members(ctx: ExtensionContext): BoardBinding[] {
	const own = binding(ctx);
	const found = new Map([[own.sessionId, own]]);
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type === "custom" && entry.customType === REMOVED) {
			const value = savedBinding(entry.data);
			if (value.boardId === own.boardId) found.delete(value.sessionId);
			continue;
		}
		if (entry.type !== "custom" || entry.customType !== MEMBER) continue;
		const value = savedBinding(entry.data);
		if (value.rootSessionId === own.sessionId && value.boardId === own.boardId)
			found.set(value.sessionId, value);
	}
	return [...found.values()];
}
export function saveMember(pi: ExtensionAPI, value: BoardBinding) {
	pi.appendEntry(MEMBER, value);
}
export function children(ctx: ExtensionContext): BoardChild[] {
	const own = binding(ctx);
	const found = new Map<string, BoardChild>();
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type === "custom" && entry.customType === REMOVED) {
			const value = savedBinding(entry.data);
			if (value.boardId === own.boardId) found.delete(value.sessionId);
			continue;
		}
		if (entry.type !== "custom" || entry.customType !== CHILD) continue;
		if (!childSchemaValidator.check(entry.data))
			throw new Error("Invalid saved board child route");
		const value = entry.data as BoardChild;
		if (
			value.parentSessionId === own.sessionId &&
			value.binding.boardId === own.boardId
		)
			found.set(value.binding.sessionId, {
				...value,
				binding: savedBinding(value.binding),
			});
	}
	return [...found.values()];
}
export function saveChild(pi: ExtensionAPI, value: BoardChild) {
	pi.appendEntry(CHILD, value);
}
export function removeMember(pi: ExtensionAPI, value: BoardBinding) {
	pi.appendEntry(REMOVED, value);
}

export function boardAliases(
	ctx: ExtensionContext,
	boardId = binding(ctx).boardId,
): [string, string][] {
	const own = binding(ctx);
	if (own.boardId === boardId && own.sessionId === own.rootSessionId)
		return [["/root", own.agentName]];
	return [];
}
