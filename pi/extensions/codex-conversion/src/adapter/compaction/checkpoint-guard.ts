import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	CompactionEntry,
	ExtensionAPI,
	ExtensionContext,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";

const OPAQUE_SAFETY_CHANNEL = "pi-codex-provider:opaque-checkpoint-route:v1";
const NATIVE_CHECKPOINT_SUMMARY = "[OpenAI native compaction checkpoint]";
const OPAQUE_CHECKPOINT_REQUIRES_ADAPTER =
	"This branch has an encrypted Codex checkpoint. Enable Pi Codex Provider on the compatible route, then convert it to a Pi summary before continuing here.";

interface OpaqueCheckpointRouteLookup {
	protocol: 1;
	ctx: ExtensionContext;
	checkpoint: CompactionEntry;
	claim(check: () => Promise<boolean>): void;
}

function isNativeCheckpoint(
	entry: SessionEntry | undefined,
): entry is CompactionEntry {
	if (entry?.type !== "compaction") return false;
	const details: unknown = entry.details;
	return (
		typeof details === "object" &&
		details !== null &&
		"strategy" in details &&
		details.strategy === "openai-responses-compaction-v2"
	);
}

export function findLatestCompactionEntry(
	entries: readonly SessionEntry[],
): CompactionEntry | undefined {
	return entries.findLast((entry) => entry.type === "compaction");
}

const AMBIGUOUS_NATIVE_CHECKPOINT =
	"The active native checkpoint has ambiguous session provenance; select its original branch before continuing";

interface IndexedNativeCheckpoint {
	entry: CompactionEntry;
	timestampMs: number;
}

interface CheckpointLookupCache {
	sessionId: string | undefined;
	scannedCount: number;
	firstEntry: SessionEntry | undefined;
	lastEntry: SessionEntry | undefined;
	leafId: string | null | undefined;
	leafEntry: SessionEntry | undefined;
	nativeCheckpoints: IndexedNativeCheckpoint[];
	lastLookup?:
		| {
				summary: string;
				tokensBefore: number;
				timestamp: number;
				ambiguous: boolean;
				result: CompactionEntry | undefined;
		  }
		| undefined;
}

const checkpointCacheBySessionManager = new WeakMap<
	object,
	CheckpointLookupCache
>();

function readOptionalEntryCount(
	sessionManager: ExtensionContext["sessionManager"],
): number | undefined {
	if (
		"getEntryCount" in sessionManager &&
		typeof (sessionManager as { getEntryCount?: unknown }).getEntryCount ===
			"function"
	) {
		return (sessionManager as { getEntryCount: () => number }).getEntryCount();
	}
	return undefined;
}

function indexNativeCheckpoint(
	entry: SessionEntry,
): IndexedNativeCheckpoint | undefined {
	if (!isNativeCheckpoint(entry)) return undefined;
	return { entry, timestampMs: Date.parse(entry.timestamp) };
}

/** Inspect the effective summary, including archived Notes checkpoints. */
export function findEffectiveNativeCheckpoint(
	messages: readonly AgentMessage[],
	ctx: ExtensionContext,
): CompactionEntry | undefined {
	const summary = messages.find(
		(message) => message.role === "compactionSummary",
	);
	if (summary?.role !== "compactionSummary") return undefined;
	const { sessionManager } = ctx;
	const sessionId =
		typeof sessionManager.getSessionId === "function"
			? sessionManager.getSessionId()
			: undefined;
	const leafId =
		typeof sessionManager.getLeafId === "function"
			? sessionManager.getLeafId()
			: undefined;
	const leafEntry =
		typeof sessionManager.getLeafEntry === "function"
			? sessionManager.getLeafEntry()
			: undefined;
	const entryCount = readOptionalEntryCount(sessionManager);

	let cache = checkpointCacheBySessionManager.get(sessionManager);
	const sameSummary = (
		lookup: CheckpointLookupCache["lastLookup"],
	): lookup is NonNullable<CheckpointLookupCache["lastLookup"]> =>
		lookup !== undefined &&
		lookup.summary === summary.summary &&
		lookup.tokensBefore === summary.tokensBefore &&
		lookup.timestamp === summary.timestamp;

	if (
		cache &&
		entryCount !== undefined &&
		cache.sessionId === sessionId &&
		cache.scannedCount === entryCount &&
		cache.leafId === leafId &&
		cache.leafEntry === leafEntry &&
		sameSummary(cache.lastLookup)
	) {
		if (cache.lastLookup.ambiguous)
			throw new Error(AMBIGUOUS_NATIVE_CHECKPOINT);
		return cache.lastLookup.result;
	}

	const entries = sessionManager.getEntries();
	let checkpointsUnchanged = false;
	if (
		cache &&
		cache.sessionId === sessionId &&
		entries.length >= cache.scannedCount &&
		(cache.scannedCount === 0 ||
			(entries[0] === cache.firstEntry &&
				entries[cache.scannedCount - 1] === cache.lastEntry))
	) {
		let added = false;
		for (let index = cache.scannedCount; index < entries.length; index++) {
			const indexed = indexNativeCheckpoint(entries[index]!);
			if (indexed) {
				cache.nativeCheckpoints.push(indexed);
				added = true;
			}
		}
		cache.scannedCount = entries.length;
		cache.firstEntry = entries[0];
		cache.lastEntry = entries.at(-1);
		cache.leafId = leafId;
		cache.leafEntry = leafEntry;
		checkpointsUnchanged = !added;
	} else {
		const nativeCheckpoints: IndexedNativeCheckpoint[] = [];
		for (const entry of entries) {
			const indexed = indexNativeCheckpoint(entry);
			if (indexed) nativeCheckpoints.push(indexed);
		}
		cache = {
			sessionId,
			scannedCount: entries.length,
			firstEntry: entries[0],
			lastEntry: entries.at(-1),
			leafId,
			leafEntry,
			nativeCheckpoints,
		};
		checkpointCacheBySessionManager.set(sessionManager, cache);
	}

	if (checkpointsUnchanged && sameSummary(cache.lastLookup)) {
		if (cache.lastLookup.ambiguous)
			throw new Error(AMBIGUOUS_NATIVE_CHECKPOINT);
		return cache.lastLookup.result;
	}

	let match: CompactionEntry | undefined;
	let ambiguous = false;
	for (const candidate of cache.nativeCheckpoints) {
		if (
			candidate.entry.summary === summary.summary &&
			candidate.entry.tokensBefore === summary.tokensBefore &&
			candidate.timestampMs === summary.timestamp
		) {
			if (match) {
				ambiguous = true;
				break;
			}
			match = candidate.entry;
		}
	}
	cache.lastLookup = {
		summary: summary.summary,
		tokensBefore: summary.tokensBefore,
		timestamp: summary.timestamp,
		ambiguous,
		result: ambiguous ? undefined : match,
	};
	if (ambiguous) throw new Error(AMBIGUOUS_NATIVE_CHECKPOINT);
	return match;
}

export async function assertOpaqueCheckpointRoute(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	checkpoint: CompactionEntry | undefined,
): Promise<void> {
	if (
		!isNativeCheckpoint(checkpoint) ||
		(checkpoint.summary.trim() &&
			checkpoint.summary !== NATIVE_CHECKPOINT_SUMMARY)
	)
		return;
	let check: (() => Promise<boolean>) | undefined;
	pi.events.emit(OPAQUE_SAFETY_CHANNEL, {
		protocol: 1,
		ctx,
		checkpoint,
		claim: (eligible) => {
			check = eligible;
		},
	} satisfies OpaqueCheckpointRouteLookup);
	if (!(await check?.())) throw new Error(OPAQUE_CHECKPOINT_REQUIRES_ADAPTER);
}
