export const BROWSE_PAGE_LIMIT = 20;
export const MAX_BROWSE_BYTES = 16_000;
export const MAX_READ_BYTES = 28_000;

export function jsonBytes(value: unknown) {
	return Buffer.byteLength(JSON.stringify(value));
}

export function jsonEncodedCharBytes(
	code: number,
	isSurrogatePair: boolean,
): number {
	if (code < 0x80) {
		if (code >= 0x20) return code === 0x22 || code === 0x5c ? 2 : 1;
		return code === 0x08 ||
			code === 0x09 ||
			code === 0x0a ||
			code === 0x0c ||
			code === 0x0d
			? 2
			: 6;
	}
	if (code < 0x800) return 2;
	if (code >= 0xd800 && code <= 0xdfff) return isSurrogatePair ? 4 : 6;
	return 3;
}

/** Scan whole code points. Core guarantees progress even below budget; Roam rejects undersized pages. */
export function textPage(
	text: string,
	startUnit: number,
	available: number,
	forceFirst = false,
) {
	if (
		!Number.isSafeInteger(startUnit) ||
		startUnit < 0 ||
		startUnit > text.length ||
		(text.codePointAt(startUnit - 1) ?? 0) > 0xffff
	)
		throw new Error("Invalid text offset");
	let unit = startUnit;
	let chars = 0;
	while (unit < text.length) {
		const pair = text.codePointAt(unit)! > 0xffff;
		const bytes = jsonEncodedCharBytes(text.charCodeAt(unit), pair);
		if (bytes > available && !(forceFirst && chars === 0)) break;
		available -= bytes;
		unit += pair ? 2 : 1;
		chars++;
	}
	return { end: unit, chars };
}

/** The envelope includes the named empty array and the host-specific cursor. */
export function pageCount<T>(
	items: readonly T[],
	limit: number,
	budget: number,
	envelopeBytes: (count: number, last: T) => number,
	forceFirst = false,
) {
	let count = 0;
	let bytes = 0;
	for (const item of items) {
		if (count === limit) break;
		bytes += jsonBytes(item) + (count ? 1 : 0);
		if (
			bytes + envelopeBytes(count + 1, item) > budget &&
			!(forceFirst && !count)
		)
			break;
		count++;
	}
	return count;
}
