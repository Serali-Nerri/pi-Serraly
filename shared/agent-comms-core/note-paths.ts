const SNIPPET_RADIUS = 80;
const MAX_SNIPPETS = 3;

export function normalizeRelativeNotePath(raw: string): string {
	const cleaned = raw.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
	if (!cleaned || /\p{Cc}/u.test(cleaned))
		throw new Error(`Invalid note path ${JSON.stringify(raw)}`);
	const segments = cleaned.split("/");
	if (
		segments.some(
			(seg) => !seg || seg === "." || seg === ".." || seg.trim() !== seg,
		)
	)
		throw new Error(`Invalid note path ${JSON.stringify(raw)}`);
	return segments.join("/");
}

export function buildSearchSnippets(
	content: string,
	foldedContent: string,
	foldedQuery: string,
): {
	match_count: number;
	snippets: string[];
} {
	if (!foldedQuery) return { match_count: 0, snippets: [] };
	let count = 0;
	let pos = 0;
	const snippets: string[] = [];
	// Case folding may expand a character, invalidating every later index.
	const useExactIndices = foldedContent.length === content.length;
	while (true) {
		const idx = foldedContent.indexOf(foldedQuery, pos);
		if (idx === -1) break;
		count++;
		if (snippets.length < MAX_SNIPPETS && useExactIndices) {
			const start = Math.max(0, idx - SNIPPET_RADIUS);
			const end = Math.min(
				content.length,
				idx + foldedQuery.length + SNIPPET_RADIUS,
			);
			const prefix = start > 0 ? "…" : "";
			const suffix = end < content.length ? "…" : "";
			snippets.push(
				`${prefix}${content.slice(start, end).replace(/\s+/g, " ").trim()}${suffix}`,
			);
		}
		pos = idx + Math.max(1, foldedQuery.length);
	}
	if (count > 0 && snippets.length === 0) {
		const collapsed = content.replace(/\s+/g, " ").trim();
		snippets.push(
			collapsed.length > SNIPPET_RADIUS * 2
				? `${collapsed.slice(0, SNIPPET_RADIUS * 2)}…`
				: collapsed,
		);
	}
	return { match_count: count, snippets };
}
