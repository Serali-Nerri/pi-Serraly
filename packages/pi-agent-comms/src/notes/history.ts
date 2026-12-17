import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	assertCursorKeys,
	BROWSE_PAGE_LIMIT,
	decodeCursor,
	packPage,
	readCursorInt,
} from "@howaboua/agent-comms-core/paging";
import { MAX_BROWSE_BYTES } from "@howaboua/agent-comms-core/response";
import { createCaseFoldMatcher } from "./case-fold.js";
import type { HistorySearch } from "./history-search.js";
import type { SearchItem } from "./history-search-protocol.js";
import {
	type HistoryItem,
	historyWindows,
	matchesHistoryItem,
} from "./history-windows.js";

const PREVIEW_CHARS = 1000;

export async function indexHistory(
	entries: readonly SessionEntry[],
	sessionId: string,
	search: HistorySearch,
): Promise<void> {
	if (!search.isEnabled(sessionId)) return;
	const { windows, retired, indexItems } = await historyWindows(
		entries,
		sessionId,
	);
	const retiredItems: SearchItem[] = [];
	const excludedIds: string[] = [];
	for (const items of windows.values()) {
		for (const item of items) {
			const indexed = retired.has(item.item_id)
				? indexItems.get(item)
				: undefined;
			if (indexed) retiredItems.push(indexed);
			else excludedIds.push(item.item_id);
		}
	}
	await search.index(sessionId, retiredItems, undefined, excludedIds);
}

function readIntCursor(
	raw: unknown,
	key: "i" | "o" | "w",
	max?: number,
): number {
	if (raw === undefined) return 0;
	if (typeof raw !== "string") throw new Error("Invalid history cursor");
	const decoded = decodeCursor(raw);
	assertCursorKeys(decoded, [key]);
	const value = readCursorInt(decoded, key, 0);
	if (value === undefined || (max !== undefined && value > max))
		throw new Error("Invalid history cursor");
	return value;
}

export async function useHistory(
	entries: readonly SessionEntry[],
	params: Record<string, unknown>,
	sessionId: string,
	search: HistorySearch,
	signal?: AbortSignal,
	liveAccess = false,
): Promise<Record<string, unknown>> {
	signal?.throwIfAborted();
	const { windows, retired, indexItems, itemsById, hasDuplicateIds } =
		await historyWindows(entries, sessionId, signal);
	const action = params["action"];

	if (action === "list_windows") {
		const values: { window_id: string; item_count: number }[] = [];
		for (const [id, items] of windows) {
			if (items.length)
				values.push({ window_id: id, item_count: items.length });
		}
		if (params["recent_first"] === true) values.reverse();
		const start = readIntCursor(params["cursor"], "w", values.length);
		const page = values.slice(start, start + BROWSE_PAGE_LIMIT + 1);
		const packed = packPage(
			page.slice(0, BROWSE_PAGE_LIMIT),
			BROWSE_PAGE_LIMIT,
			page.length > BROWSE_PAGE_LIMIT,
			MAX_BROWSE_BYTES,
			(returnedCount) => ({ w: start + returnedCount }),
		);
		return {
			windows: packed.results,
			has_more: Boolean(packed.has_more),
			...(packed.next_cursor ? { next_cursor: packed.next_cursor } : {}),
		};
	}

	if (action === "read_item") {
		const itemId = params["item_id"];
		if (typeof itemId !== "string" || !itemId)
			throw new Error("history read requires item_id as a string");
		const windowId = params["window_id"];
		let item: HistoryItem | undefined;
		if (typeof windowId === "string" && windowId) {
			const resolvedWindow = windows.has(windowId)
				? windowId
				: windowId === `session:${sessionId}`
					? windows.keys().next().value
					: undefined;
			if (resolvedWindow !== undefined) {
				if (!hasDuplicateIds) {
					const candidate = itemsById.get(itemId);
					if (candidate?.window_id === resolvedWindow) item = candidate;
				} else {
					item = windows
						.get(resolvedWindow)
						?.find((candidate) => candidate.item_id === itemId);
				}
			}
		} else if (!hasDuplicateIds) {
			item = itemsById.get(itemId);
		} else {
			for (const items of [...windows.values()].reverse()) {
				item = items.find((candidate) => candidate.item_id === itemId);
				if (item) break;
			}
		}
		if (!item) return { item: null };
		const { render: _, ...metadata } = item;
		const offset = readIntCursor(params["cursor"], "o");
		return {
			item: {
				...metadata,
				...search.pages.read(item, offset),
			},
		};
	}

	if (action !== "list_items" && action !== "search_contents")
		throw new Error("Unknown history action");
	if (
		action === "search_contents" &&
		(typeof params["query"] !== "string" || !params["query"].trim())
	)
		throw new Error("history search requires a nonblank query");

	const windowFilter = params["window_id"];
	const roleFilter = params["role"];
	const toolFilter = params["tool_name"];
	const recentFirst = params["recent_first"] === true;

	let items: readonly HistoryItem[];
	if (windowFilter) {
		const scoped =
			typeof windowFilter === "string" ? windows.get(windowFilter) : undefined;
		if (!scoped?.length) {
			items = [];
		} else if (!roleFilter && !toolFilter) {
			items = scoped;
		} else {
			const filtered: HistoryItem[] = [];
			for (const item of scoped) {
				if (
					(!roleFilter || item.role === roleFilter) &&
					(!toolFilter || item.tool_name === toolFilter)
				)
					filtered.push(item);
			}
			items = filtered;
		}
	} else {
		const filtered: HistoryItem[] = [];
		for (const list of windows.values()) {
			for (const item of list) {
				if (
					(!roleFilter || item.role === roleFilter) &&
					(!toolFilter || item.tool_name === toolFilter)
				)
					filtered.push(item);
			}
		}
		items = filtered;
	}

	const ranked =
		action === "search_contents" &&
		search.isEnabled(sessionId) &&
		!liveAccess &&
		!params["agent_name"] &&
		(!roleFilter || roleFilter === "user" || roleFilter === "assistant") &&
		!toolFilter &&
		(!windowFilter || items.every((item) => retired.has(item.item_id)));

	let start: number;
	let windowSlice: readonly HistoryItem[];

	if (action === "search_contents" && ranked) {
		const retiredItems: SearchItem[] = [];
		for (const item of items) {
			if (!retired.has(item.item_id)) continue;
			const indexed = indexItems.get(item);
			if (indexed) retiredItems.push(indexed);
		}
		let requestedLimit: number;
		if (params["cursor"] === undefined) {
			requestedLimit = BROWSE_PAGE_LIMIT;
		} else {
			try {
				requestedLimit =
					readIntCursor(params["cursor"], "i") + BROWSE_PAGE_LIMIT;
			} catch {
				requestedLimit = Math.max(BROWSE_PAGE_LIMIT, items.length);
			}
		}
		const matches = await search.search(
			sessionId,
			retiredItems,
			String(params["query"]),
			requestedLimit,
			recentFirst,
			signal,
		);
		start = readIntCursor(params["cursor"], "i", matches.length);
		const pageMatches = matches.slice(start, start + BROWSE_PAGE_LIMIT + 1);
		if (!hasDuplicateIds) {
			windowSlice = pageMatches.map((item) => itemsById.get(item.item_id)!);
		} else {
			const canonical = new Map(items.map((item) => [item.item_id, item]));
			windowSlice = pageMatches.map((item) => canonical.get(item.item_id)!);
		}
	} else if (action === "search_contents") {
		start = readIntCursor(params["cursor"], "i");
		const needed = start + BROWSE_PAGE_LIMIT + 1;
		const matcher = createCaseFoldMatcher(String(params["query"]).trim());
		const matches: HistoryItem[] = [];
		if (recentFirst) {
			for (let i = items.length - 1, checked = 0; i >= 0; i--, checked++) {
				if ((checked & 255) === 0) signal?.throwIfAborted();
				const item = items[i]!;
				if (matchesHistoryItem(item, matcher)) {
					matches.push(item);
					if (matches.length >= needed) break;
				}
			}
		} else {
			for (let i = 0; i < items.length; i++) {
				if ((i & 255) === 0) signal?.throwIfAborted();
				const item = items[i]!;
				if (matchesHistoryItem(item, matcher)) {
					matches.push(item);
					if (matches.length >= needed) break;
				}
			}
		}
		if (start > matches.length) throw new Error("Invalid history cursor");
		windowSlice = matches.slice(start, start + BROWSE_PAGE_LIMIT + 1);
	} else {
		start = readIntCursor(params["cursor"], "i", items.length);
		const take = Math.min(BROWSE_PAGE_LIMIT + 1, items.length - start);
		if (!recentFirst) {
			windowSlice = items.slice(start, start + take);
		} else {
			const reversed: HistoryItem[] = [];
			for (let i = 0; i < take; i++) {
				reversed.push(items[items.length - 1 - start - i]!);
			}
			windowSlice = reversed;
		}
	}

	const previews = windowSlice.slice(0, BROWSE_PAGE_LIMIT).map((item) => {
		const { render, ...metadata } = item;
		const content = render();
		return {
			...metadata,
			preview:
				content.length > PREVIEW_CHARS
					? `${content.slice(0, PREVIEW_CHARS)}…`
					: content,
			content_chars: content.length,
		};
	});
	const packed = packPage(
		previews,
		BROWSE_PAGE_LIMIT,
		windowSlice.length > BROWSE_PAGE_LIMIT,
		MAX_BROWSE_BYTES,
		(returnedCount) => ({ i: start + returnedCount }),
	);
	return {
		results: packed.results,
		has_more: Boolean(packed.has_more),
		...(packed.next_cursor ? { next_cursor: packed.next_cursor } : {}),
	};
}
