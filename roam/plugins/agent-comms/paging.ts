import { hash } from "node:crypto";
import type { JsonValue } from "@earendil-works/pi-roam/v1";

import {
	BROWSE_PAGE_LIMIT,
	MAX_BROWSE_BYTES,
	jsonBytes,
	pageCount,
	textPage,
} from "./shared/agent-comms-core/paging.ts";
export {
	BROWSE_PAGE_LIMIT,
	jsonBytes,
	MAX_READ_BYTES as READ_BYTES,
} from "./shared/agent-comms-core/paging.ts";

/** Bind positions to the original request. Access is checked afresh on every call. */
export function pageCursor(scope: readonly unknown[], raw?: string) {
	function encode(position: number, offset: number) {
		const digest = hash(
			"sha256",
			JSON.stringify([scope, position, offset]),
			"base64url",
		);
		return [position, offset, digest.slice(0, 16)].join(".");
	}
	const [at, skip] = raw?.split(".") ?? [];
	const position = at === undefined ? undefined : Number(at);
	const offset = skip === undefined ? 0 : Number(skip);
	if (
		position !== undefined &&
		(!Number.isSafeInteger(position) ||
			position < 1 ||
			!Number.isSafeInteger(offset) ||
			offset < 0 ||
			raw !== encode(position, offset))
	)
		throw new Error(
			"Invalid or stale cursor. Restart with the original arguments",
		);
	return {
		position,
		offset,
		page: (next?: number, skip = 0): Record<string, JsonValue> =>
			next === undefined
				? { has_more: false }
				: { has_more: true, next_cursor: encode(next, skip) },
	};
}

export type PageCursor = ReturnType<typeof pageCursor>;

/** The first omitted hit starts the next page, even when a byte cut wins over the item limit. */
export function browsePage<T extends JsonValue>(
	items: T[],
	cursor: PageCursor,
	key: string,
	position: (item: T, index: number) => number,
	metadata: Record<string, JsonValue> = {},
): Record<string, JsonValue> {
	const envelope = jsonBytes({
		[key]: [],
		...metadata,
		...cursor.page(Number.MAX_SAFE_INTEGER),
	});
	const count = pageCount(
		items,
		BROWSE_PAGE_LIMIT,
		MAX_BROWSE_BYTES,
		() => envelope,
	);
	if (!count && items.length) throw new Error("Item exceeds page budget");
	return {
		[key]: items.slice(0, count),
		...metadata,
		...cursor.page(
			count < items.length ? position(items[count]!, count) : undefined,
		),
	};
}

/** Inclusive start, exclusive end in UTF-16. Budget counts escaped JSON text without its quotes. */
export function textPageEnd(body: string, offset: number, available: number) {
	return textPage(body, offset, available).end;
}
