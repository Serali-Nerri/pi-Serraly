import { hasEntryPrefix } from "./entry-prefix.js";
import type {
	ExtensionContext,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";

export const CONTEXT_AGENT_ENTRY = "codex-context-agent";

export interface ContextAgentIdentity {
	protocol: 1;
	sessionId: string;
	threadId: string;
	agentName: string;
	storageAgentName?: string;
	storage?: "session";
	accountScope?: string;
	backendUrl?: string;
	routing?: unknown;
}

export type ContextAgentBinding = Omit<
	ContextAgentIdentity,
	"threadId" | "storage"
> & {
	storage: "session";
};

export const CONTEXT_AGENT_PATTERN =
	"^/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$";

const CONTEXT_AGENT_REGEX = new RegExp(CONTEXT_AGENT_PATTERN);
const CANONICAL_THREAD_ID_REGEX =
	/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

export function isContextAgentName(value: unknown): value is string {
	return typeof value === "string" && CONTEXT_AGENT_REGEX.test(value);
}

export function canonicalAgentName(threadId: string): string {
	if (threadId === "root")
		throw new Error(
			"Pi session ID root conflicts with the legacy /root reference; start a session with another ID",
		);
	const name = `/${threadId}`;
	if (!CANONICAL_THREAD_ID_REGEX.test(threadId))
		throw new Error("Invalid Pi session identity");
	return name;
}

export function contextStorageAgentName(
	identity: Pick<ContextAgentIdentity, "agentName" | "storageAgentName">,
): string {
	return identity.storageAgentName ?? identity.agentName;
}

/** /root is a local compatibility alias, never an authenticated storage address. */
export function contextAgentNames(
	identity: Pick<
		ContextAgentIdentity,
		"agentName" | "storageAgentName" | "threadId" | "sessionId"
	>,
): string[] {
	return [
		...new Set([
			identity.agentName,
			contextStorageAgentName(identity),
			...(identity.threadId === identity.sessionId ? ["/root"] : []),
		]),
	];
}

export function canonicalContextIdentity<T extends ContextAgentIdentity>(
	identity: T,
): T {
	const agentName = canonicalAgentName(identity.threadId);
	return {
		...identity,
		agentName,
		...(contextStorageAgentName(identity) === agentName
			? {}
			: { storageAgentName: contextStorageAgentName(identity) }),
	};
}

export function parseContextAgentBinding(input: unknown): ContextAgentBinding {
	const value = input as Partial<ContextAgentBinding> | undefined;
	if (
		value?.protocol !== 1 ||
		typeof value.sessionId !== "string" ||
		!value.sessionId ||
		typeof value.agentName !== "string" ||
		!isContextAgentName(value.agentName) ||
		(value.storageAgentName !== undefined &&
			!isContextAgentName(value.storageAgentName)) ||
		value.storage !== "session"
	)
		throw new Error("Invalid Codex context identity");
	return {
		protocol: 1,
		sessionId: value.sessionId,
		agentName: value.agentName,
		...(value.storageAgentName === undefined
			? {}
			: { storageAgentName: value.storageAgentName }),
		storage: value.storage,
		...(value.routing === undefined ? {} : { routing: value.routing }),
	};
}

const agentIdentities = new WeakMap<
	SessionEntry,
	{
		threadId: string;
		entries: SessionEntry[];
		identity: ContextAgentIdentity | undefined;
	}
>();

export function contextAgentIdentity(
	ctx: Pick<ExtensionContext, "sessionManager">,
): ContextAgentIdentity {
	const threadId = ctx.sessionManager.getSessionId();
	const entries = ctx.sessionManager.getEntries();
	let identity: ContextAgentIdentity | undefined;
	const first = entries[0];
	const cached = first && agentIdentities.get(first);
	// Identity belongs to the session, not its active branch. Forks get a new identity.
	if (
		cached &&
		cached.threadId === threadId &&
		hasEntryPrefix(entries, cached.entries)
	) {
		identity = cached.identity;
		if (entries.length > cached.entries.length) {
			for (let i = cached.entries.length; i < entries.length; i++) {
				const entry = entries[i]!;
				if (entry.type !== "custom" || entry.customType !== CONTEXT_AGENT_ENTRY)
					continue;
				const value = entry.data as Partial<ContextAgentIdentity> | undefined;
				if (value?.threadId !== threadId) continue;
				if (identity)
					throw new Error("Conflicting persisted Codex context identities");
				identity = { ...parseContextAgentBinding(value), threadId };
			}
			for (let i = cached.entries.length; i < entries.length; i++) {
				cached.entries.push(entries[i]!);
			}
			cached.identity = identity;
		}
	} else {
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i]!;
			if (entry.type !== "custom" || entry.customType !== CONTEXT_AGENT_ENTRY)
				continue;
			const value = entry.data as Partial<ContextAgentIdentity> | undefined;
			if (value?.threadId !== threadId) continue;
			if (identity)
				throw new Error("Conflicting persisted Codex context identities");
			identity = { ...parseContextAgentBinding(value), threadId };
		}
		if (first)
			agentIdentities.set(first, {
				threadId,
				entries: entries.slice(),
				identity,
			});
	}
	return canonicalContextIdentity(
		identity ?? {
			protocol: 1,
			sessionId: threadId,
			threadId,
			agentName: canonicalAgentName(threadId),
		},
	);
}

export function contextTargetAgent(
	namespace: "history" | "notes",
	params: Record<string, unknown>,
	agentName: string,
): string {
	if (namespace === "notes") {
		const agentParam = params["agent"];
		if (
			typeof agentParam === "string" &&
			agentParam !== "" &&
			agentParam !== "me" &&
			agentParam !== "/" &&
			agentParam !== "all" &&
			agentParam !== "*"
		) {
			const target = agentParam.startsWith("/")
				? agentParam
				: `${agentName}/${agentParam}`;
			if (!isContextAgentName(target))
				throw new Error("Invalid notes agent namespace");
			return target;
		}
		const value = params["path"] ?? params["prefix"] ?? params["path_prefix"];
		if (value === undefined || value === null || value === "") return agentName;
		if (typeof value !== "string")
			throw new Error("Context path must be a string");
		if (!value.startsWith("/")) return agentName;
		const boundary = /\/notes(?:\/|$)/.exec(value)?.index ?? -1;
		const target = boundary < 0 ? "" : value.slice(0, boundary);
		if (
			!isContextAgentName(target) ||
			!/^\/notes(?:\/|$)/.test(value.slice(boundary))
		)
			throw new Error("Absolute note paths must use <agent>/notes[/path]");
		return target;
	}
	const value = params["agent"] ?? params["agent_name"];
	if (value === undefined || value === null || value === "") return agentName;
	if (typeof value !== "string")
		throw new Error("Context path must be a string");
	const target = value.startsWith("/") ? value : `${agentName}/${value}`;
	if (!isContextAgentName(target))
		throw new Error("Invalid history agent name");
	return target;
}
