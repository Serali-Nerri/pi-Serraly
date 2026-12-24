import { hasEntryPrefix } from "./entry-prefix.js";
import { setImmediate } from "node:timers/promises";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	encodeCursor,
	sliceStringToFitBytes,
} from "@howaboua/agent-comms-core/paging";
import { MAX_READ_BYTES } from "@howaboua/agent-comms-core/response";
import type { CaseFoldMatcher } from "./case-fold.js";
import { type WindowDetails, windowDetails } from "./window-message.js";

export interface HistoryItem {
	window_id: string;
	item_id: string;
	role: string;
	tool_name?: string;
	render(): string;
}

/** Keep at most one in-flight render, independent of Pi's retained entry count. */
export class HistoryPages {
	private continuation:
		| {
				item: WeakRef<HistoryItem>;
				rendered: string;
				nextOffset: number;
				nextCodeUnit: number;
		  }
		| undefined;

	read(item: HistoryItem, offset: number) {
		const cached =
			this.continuation?.item.deref() === item ? this.continuation : undefined;
		const full = cached?.rendered ?? item.render();
		const shellBytes = 512;
		const maxBytes = Math.max(512, MAX_READ_BYTES - shellBytes);
		const hint =
			cached && cached.nextOffset <= offset
				? { offset: cached.nextOffset, codeUnit: cached.nextCodeUnit }
				: undefined;
		const sliced = sliceStringToFitBytes(full, offset, maxBytes, hint);
		const hasMore = sliced.hasMore;
		this.continuation = hasMore
			? {
					item: cached?.item ?? new WeakRef(item),
					rendered: full,
					nextOffset: sliced.nextOffset,
					nextCodeUnit: sliced.nextCodeUnit,
				}
			: undefined;
		return {
			content: sliced.text,
			has_more: hasMore,
			...(hasMore
				? { next_cursor: encodeCursor({ o: sliced.nextOffset }) }
				: {}),
		};
	}

	clear(): void {
		this.continuation = undefined;
	}
}

// Cache lazy metadata, not rendered content: Pi retains persisted entries.
const cachedItems = new WeakMap<SessionEntry, HistoryItem>();
const indexItems = new WeakMap<
	HistoryItem,
	{ item_id: string; content: string }
>();
const itemEntries = new WeakMap<HistoryItem, SessionEntry>();

const LEGACY_DEVELOPER_CUSTOM_TYPES = new Set([
	"codex-developer-message",
	"codex-context-window",
	"codex-current-time-reminder",
	"codex-toolkit-update",
	"codex-notebook-status",
	"codex-context-briefing",
]);

function customHistoryRole(
	entry: Extract<SessionEntry, { type: "custom_message" }>,
): string {
	// Persisted developer metadata is a wire contract, not a package dependency.
	const details = entry.details;
	const metadata =
		details &&
		typeof details === "object" &&
		"@howaboua/pi-codex-conversion/developer-message" in details
			? details["@howaboua/pi-codex-conversion/developer-message"]
			: LEGACY_DEVELOPER_CUSTOM_TYPES.has(entry.customType)
				? details
				: undefined;
	return metadata &&
		typeof metadata === "object" &&
		"protocol" in metadata &&
		metadata.protocol === 1 &&
		"id" in metadata &&
		typeof metadata.id === "string" &&
		metadata.id.trim() !== ""
		? "developer"
		: "user";
}

/** Match an item without joining multi-block messages unless the query spans lines. */
export function matchesHistoryItem(
	item: HistoryItem,
	matcher: CaseFoldMatcher,
): boolean {
	if (matcher.hasNewline) return matcher.matches(item.render());
	const entry = itemEntries.get(item);
	if (!entry) return matcher.matches(item.render());
	if (entry.type === "message") {
		const message = entry.message;
		if (!("content" in message))
			return matcher.matches(JSON.stringify(message));
		if (typeof message.content === "string")
			return matcher.matches(message.content);
		for (const block of message.content) {
			if (block.type === "text") {
				if (matcher.matches(block.text)) return true;
			} else if (block.type === "thinking") {
				if (matcher.matches(block.thinking)) return true;
			} else if (block.type === "toolCall") {
				if (
					matcher.matches(
						JSON.stringify({
							tool: block.name,
							arguments: block.arguments,
						}),
					)
				)
					return true;
			} else if (block.type === "image") {
				if (matcher.matches(`[image ${block.mimeType}]`)) return true;
			} else if (matcher.matches(JSON.stringify(block))) {
				return true;
			}
		}
		return false;
	}
	if (entry.type === "custom_message") {
		if (typeof entry.content === "string")
			return matcher.matches(entry.content);
		for (const block of entry.content) {
			if (matcher.matches(block.type === "text" ? block.text : "[image]"))
				return true;
		}
		return false;
	}
	return matcher.matches(item.render());
}

function buildHistoryItem(
	entry: SessionEntry,
	windowId: string,
	boundary: WindowDetails | undefined,
): HistoryItem | undefined {
	const cached = cachedItems.get(entry);
	if (cached?.window_id === windowId) return cached;
	let item: HistoryItem | undefined;
	if (entry.type === "message") {
		const message = entry.message;
		const call =
			message.role === "assistant"
				? message.content.find((block) => block.type === "toolCall")
				: undefined;
		const toolName =
			message.role === "toolResult"
				? message.toolName
				: call?.type === "toolCall"
					? call.name
					: undefined;
		const render = () =>
			!("content" in message)
				? JSON.stringify(message)
				: typeof message.content === "string"
					? message.content
					: message.content
							.map((block) => {
								if (block.type === "text") return block.text;
								if (block.type === "thinking") return block.thinking;
								if (block.type === "toolCall")
									return JSON.stringify({
										tool: block.name,
										arguments: block.arguments,
									});
								if (block.type === "image") return `[image ${block.mimeType}]`;
								return JSON.stringify(block);
							})
							.join("\n");
		item = {
			window_id: windowId,
			item_id: entry.id,
			role: message.role === "toolResult" ? "tool" : message.role,
			...(toolName ? { tool_name: toolName } : {}),
			render,
		};
		if (message.role === "user" || message.role === "assistant") {
			const body = message.content;
			const hasText =
				typeof body === "string"
					? body.length > 0
					: body.some(
							(block) => block.type === "text" && block.text.length > 0,
						);
			let indexedContent: string | undefined;
			if (hasText)
				indexItems.set(item, {
					item_id: item.item_id,
					get content() {
						return (indexedContent ??=
							typeof body === "string"
								? body
								: body
										.filter((block) => block.type === "text")
										.map((block) => block.text)
										.join("\n"));
					},
				});
		}
	} else if (entry.type === "custom_message" && !boundary) {
		item = {
			window_id: windowId,
			item_id: entry.id,
			role: customHistoryRole(entry),
			render() {
				return typeof entry.content === "string"
					? entry.content
					: entry.content
							.map((block) => (block.type === "text" ? block.text : "[image]"))
							.join("\n");
			},
		};
	}
	if (item) {
		cachedItems.set(entry, item);
		itemEntries.set(item, entry);
	}
	return item;
}

interface CachedHistorySnapshot {
	sessionId: string;
	entries: SessionEntry[];
	hasWindowBoundary: boolean;
	currentWindowId: string;
	activeStart: number;
	positions: Map<string, number>;
	windows: Map<string, HistoryItem[]>;
	retired: Set<string>;
	itemsById: Map<string, HistoryItem>;
	hasDuplicateIds: boolean;
}

// Saved reads also pass through here. Let the branch go when its owner does.
const snapshots = new WeakMap<SessionEntry, CachedHistorySnapshot>();

export interface HistoryWindowsResult {
	windows: Map<string, HistoryItem[]>;
	retired: Set<string>;
	indexItems: Pick<typeof indexItems, "get" | "has">;
	itemsById: Map<string, HistoryItem>;
	hasDuplicateIds: boolean;
}

/** Pi's selected JSONL branch is the archive. */
export async function historyWindows(
	entries: readonly SessionEntry[],
	sessionId: string,
	signal?: AbortSignal,
): Promise<HistoryWindowsResult> {
	signal?.throwIfAborted();
	const first = entries[0];
	const prev = first && snapshots.get(first);
	if (
		first &&
		prev &&
		prev.sessionId === sessionId &&
		hasEntryPrefix(entries, prev.entries)
	) {
		if (entries.length === prev.entries.length) {
			return {
				windows: prev.windows,
				retired: prev.retired,
				indexItems,
				itemsById: prev.itemsById,
				hasDuplicateIds: prev.hasDuplicateIds,
			};
		}
		// Check whether an untrimmed initial window-0 boundary arrived in the suffix,
		// which renames the initial window from session:<id> to currentWindowId.
		let needsFullRebuild = false;
		let deltaActiveStart = prev.activeStart;
		const deltaBoundaries: (WindowDetails | undefined)[] = [];
		const deltaStart = prev.entries.length;
		const deltaPositions = new Map<string, number>();
		const getPosition = (id: string) =>
			deltaPositions.get(id) ?? prev.positions.get(id);
		let hasWindowBoundary = prev.hasWindowBoundary;
		for (let position = deltaStart; position < entries.length; position++) {
			const entry = entries[position]!;
			deltaPositions.set(entry.id, position);
			const boundary = windowDetails(entry);
			deltaBoundaries.push(boundary);
			if (boundary?.kind === "window") {
				if (
					!hasWindowBoundary &&
					!boundary.trim &&
					boundary.identity.windowNumber === 0
				) {
					needsFullRebuild = true;
					break;
				}
				hasWindowBoundary = true;
				if (boundary.trim) {
					const tail =
						boundary.tail && getPosition(boundary.tail.firstKeptEntryId);
					const nextStart =
						tail !== undefined && tail < position ? tail : position + 1;
					if (nextStart < deltaActiveStart) {
						needsFullRebuild = true;
						break;
					}
					deltaActiveStart = nextStart;
				}
			}
			if (entry.type === "compaction") {
				const kept = getPosition(entry.firstKeptEntryId);
				if (kept !== undefined && kept <= position)
					deltaActiveStart = Math.max(deltaActiveStart, kept);
			}
		}
		if (!needsFullRebuild) {
			const windows = new Map(prev.windows);
			const clonedWindows = new Set<string>();
			const getMutableWindow = (id: string): HistoryItem[] => {
				let list = windows.get(id);
				if (!list) {
					list = [];
					windows.set(id, list);
					clonedWindows.add(id);
				} else if (!clonedWindows.has(id)) {
					list = list.slice();
					windows.set(id, list);
					clonedWindows.add(id);
				}
				return list;
			};
			let windowId = prev.currentWindowId;
			let hasDuplicateIds = prev.hasDuplicateIds;
			const deltaItems: HistoryItem[] = [];
			for (let position = deltaStart; position < entries.length; position++) {
				if (position - deltaStart > 0 && (position - deltaStart) % 512 === 0) {
					await setImmediate();
					signal?.throwIfAborted();
				}
				const entry = entries[position]!;
				const boundary = deltaBoundaries[position - deltaStart];
				if (boundary?.kind === "window") {
					windowId = boundary.identity.currentWindowId;
					if (!windows.has(windowId)) {
						windows.set(windowId, []);
						clonedWindows.add(windowId);
					}
					continue;
				}
				const item = buildHistoryItem(entry, windowId, boundary);
				if (item) {
					getMutableWindow(windowId).push(item);
					deltaItems.push(item);
				}
			}
			for (const [id, pos] of deltaPositions) {
				prev.positions.set(id, pos);
			}
			const itemsById = prev.itemsById;
			for (const item of deltaItems) {
				if (itemsById.has(item.item_id)) hasDuplicateIds = true;
				itemsById.set(item.item_id, item);
			}
			let retired = prev.retired;
			if (deltaActiveStart > prev.activeStart) {
				retired = new Set(prev.retired);
				for (let i = prev.activeStart; i < deltaActiveStart; i++) {
					retired.add(entries[i]!.id);
				}
			}
			const snapshotEntries = prev.entries;
			for (let i = deltaStart; i < entries.length; i++) {
				snapshotEntries.push(entries[i]!);
			}
			snapshots.set(first, {
				sessionId,
				entries: snapshotEntries,
				hasWindowBoundary,
				currentWindowId: windowId,
				activeStart: deltaActiveStart,
				positions: prev.positions,
				windows,
				retired,
				itemsById,
				hasDuplicateIds,
			});
			return { windows, retired, indexItems, itemsById, hasDuplicateIds };
		}
	}

	let windowId = `session:${sessionId}`;
	let activeStart = 0;
	let hasWindowBoundary = false;
	const positions = new Map<string, number>();
	const boundaries = new Map<number, WindowDetails>();
	for (let position = 0; position < entries.length; position++) {
		const entry = entries[position]!;
		positions.set(entry.id, position);
		const boundary = windowDetails(entry);
		if (boundary) boundaries.set(position, boundary);
		if (boundary?.kind === "window") {
			// Pi persists the initial kickoff before the returned window message.
			if (
				!hasWindowBoundary &&
				!boundary.trim &&
				boundary.identity.windowNumber === 0
			)
				windowId = boundary.identity.currentWindowId;
			hasWindowBoundary = true;
			if (boundary.trim) {
				const tail =
					boundary.tail && positions.get(boundary.tail.firstKeptEntryId);
				activeStart =
					tail !== undefined && tail < position ? tail : position + 1;
			}
		}
		if (entry.type === "compaction") {
			const kept = positions.get(entry.firstKeptEntryId);
			if (kept !== undefined && kept <= position)
				activeStart = Math.max(activeStart, kept);
		}
	}
	const retired = new Set<string>();
	for (let i = 0; i < activeStart; i++) retired.add(entries[i]!.id);
	const windows = new Map<string, HistoryItem[]>();
	let currentItems: HistoryItem[] = [];
	windows.set(windowId, currentItems);
	const itemsById = new Map<string, HistoryItem>();
	let hasDuplicateIds = false;
	for (let position = 0; position < entries.length; position++) {
		if (position > 0 && position % 512 === 0) {
			await setImmediate();
			signal?.throwIfAborted();
		}
		const entry = entries[position]!;
		const boundary = boundaries.get(position);
		if (boundary?.kind === "window") {
			windowId = boundary.identity.currentWindowId;
			let existing = windows.get(windowId);
			if (!existing) {
				existing = [];
				windows.set(windowId, existing);
			}
			currentItems = existing;
			continue;
		}
		const item = buildHistoryItem(entry, windowId, boundary);
		if (item) {
			currentItems.push(item);
			if (itemsById.has(item.item_id)) hasDuplicateIds = true;
			itemsById.set(item.item_id, item);
		}
	}
	if (first)
		snapshots.set(first, {
			sessionId,
			entries: entries.slice(),
			hasWindowBoundary,
			currentWindowId: windowId,
			activeStart,
			positions,
			windows,
			retired,
			itemsById,
			hasDuplicateIds,
		});
	return { windows, retired, indexItems, itemsById, hasDuplicateIds };
}
