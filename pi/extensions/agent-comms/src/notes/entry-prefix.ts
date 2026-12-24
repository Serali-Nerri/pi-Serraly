import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/** A shared first entry locates a cache; only the full prefix proves it still applies. */
export function hasEntryPrefix(
	entries: readonly SessionEntry[],
	cached: readonly SessionEntry[],
): boolean {
	if (entries.length < cached.length) return false;
	for (let i = 0; i < cached.length; i++) {
		if (entries[i] !== cached[i]) return false;
	}
	return true;
}
