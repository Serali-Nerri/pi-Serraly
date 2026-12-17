import { getCurrentTools } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { EXEC_TOOL_NAMES, NESTED_ADAPTER_TOOL_NAMES } from "./tool-set.ts";

const NATIVE_NESTED_SELECTION_ENTRY =
	"pi-codex-conversion-native-nested-selection";

type Branch = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;
type NativeSelectionFormat = "audio-deferred" | "current" | "pre-audio";

const MAX_CACHED_LEAVES = 128;

interface NativeSelectionCache {
	sessionId: string | undefined;
	byLeafId: Map<string, NativeSelectionFormat | undefined>;
}

const nativeSelectionCacheBySessionManager = new WeakMap<
	object,
	NativeSelectionCache
>();

function parseNativeSelectionMarker(
	entry: Branch[number],
): NativeSelectionFormat | undefined {
	if (
		entry.type !== "custom" ||
		entry.customType !== NATIVE_NESTED_SELECTION_ENTRY
	)
		return undefined;
	const { data } = entry;
	if (data && typeof data === "object" && "readAudioDeferred" in data)
		return data.readAudioDeferred === true ? "audio-deferred" : "current";
	return "pre-audio";
}

function nativeSelectionFormat(
	branch: Branch,
): NativeSelectionFormat | undefined {
	for (let index = branch.length - 1; index >= 0; index--) {
		const format = parseNativeSelectionMarker(branch[index]!);
		if (format !== undefined) return format;
	}
	return undefined;
}

function getSessionCache(
	sessionManager: ExtensionContext["sessionManager"],
): NativeSelectionCache {
	const sessionId =
		typeof sessionManager.getSessionId === "function"
			? sessionManager.getSessionId()
			: undefined;
	let cache = nativeSelectionCacheBySessionManager.get(sessionManager);
	if (!cache || cache.sessionId !== sessionId) {
		cache = { sessionId, byLeafId: new Map() };
		nativeSelectionCacheBySessionManager.set(sessionManager, cache);
	}
	return cache;
}

function cacheLeafFormat(
	cache: NativeSelectionCache,
	leafId: string,
	format: NativeSelectionFormat | undefined,
): void {
	cache.byLeafId.delete(leafId);
	cache.byLeafId.set(leafId, format);
	if (cache.byLeafId.size > MAX_CACHED_LEAVES) {
		const oldest = cache.byLeafId.keys().next().value;
		if (oldest !== undefined) cache.byLeafId.delete(oldest);
	}
}

function getNativeSelectionFormat(
	sessionManager: ExtensionContext["sessionManager"],
): NativeSelectionFormat | undefined {
	if (typeof sessionManager.getLeafId !== "function") {
		return nativeSelectionFormat(sessionManager.getBranch());
	}
	const leafId = sessionManager.getLeafId();
	if (leafId === null) {
		return nativeSelectionFormat(sessionManager.getBranch());
	}
	const cache = getSessionCache(sessionManager);
	if (cache.byLeafId.has(leafId)) {
		return cache.byLeafId.get(leafId);
	}
	if (typeof sessionManager.getEntry === "function") {
		let currentId: string | null = leafId;
		const visited = new Set<string>();
		while (currentId !== null) {
			if (visited.has(currentId)) break;
			visited.add(currentId);
			if (cache.byLeafId.has(currentId)) {
				const inherited = cache.byLeafId.get(currentId);
				cacheLeafFormat(cache, leafId, inherited);
				return inherited;
			}
			const entry = sessionManager.getEntry(currentId);
			if (!entry) break;
			const format = parseNativeSelectionMarker(entry);
			if (format !== undefined) {
				cacheLeafFormat(cache, leafId, format);
				return format;
			}
			currentId = entry.parentId;
		}
		if (currentId === null) {
			cacheLeafFormat(cache, leafId, undefined);
			return undefined;
		}
	}
	const format = nativeSelectionFormat(sessionManager.getBranch());
	cacheLeafFormat(cache, leafId, format);
	return format;
}

/** Only a saved Code loadout can imply missing defaults. Empty native
 * selections are deliberate; before native dispatch Pi saved no nested names. */
export function nestedSelectionMigration(
	ctx: ExtensionContext,
	selected: readonly string[],
): "all" | "audio" | undefined {
	const format = getNativeSelectionFormat(ctx.sessionManager);
	if (format === "current") return;
	if (format === "audio-deferred") return "audio";
	const hasNested = NESTED_ADAPTER_TOOL_NAMES.some((name) =>
		selected.includes(name),
	);
	if (format === "pre-audio") return hasNested ? "audio" : undefined;
	const branch = ctx.sessionManager.getBranch();
	const recordedNames = getCurrentTools(
		branch.flatMap((entry) =>
			entry.type === "message" ? [entry.message] : [],
		),
	).map(({ name }) => name);
	if (!EXEC_TOOL_NAMES.every((name) => recordedNames.includes(name))) return;
	if (hasNested) return "audio";
	if (!NESTED_ADAPTER_TOOL_NAMES.some((name) => recordedNames.includes(name)))
		return "all";
}

/** Pi owns the selected names. Record only when a missing read_audio means
 * host suppression rather than deselection, including after model changes. */
export function recordNativeNestedSelection(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	readAudioDeferred = false,
): void {
	const format: NativeSelectionFormat = readAudioDeferred
		? "audio-deferred"
		: "current";
	if (getNativeSelectionFormat(ctx.sessionManager) !== format) {
		pi.appendEntry(NATIVE_NESTED_SELECTION_ENTRY, { readAudioDeferred });
		if (typeof ctx.sessionManager.getLeafId === "function") {
			const updatedLeafId = ctx.sessionManager.getLeafId();
			if (updatedLeafId !== null) {
				cacheLeafFormat(
					getSessionCache(ctx.sessionManager),
					updatedLeafId,
					format,
				);
			}
		}
	}
}
