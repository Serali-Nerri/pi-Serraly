export interface ParsedMention {
	readonly name: string;
	readonly raw: string;
	readonly start: number;
	readonly end: number;
}

export function hasMentionBoundary(text: string, start: number): boolean {
	return !/[A-Za-z0-9_\\$/]/.test(text[start - 1] ?? "");
}

interface BacktickRun {
	readonly start: number;
	readonly width: number;
	readonly openingWidth: number;
}

export function parseMentions(text: string): ParsedMention[] {
	const mentions: ParsedMention[] = [];
	const seen = new Set<string>();
	const fenceLine = /(?: {0,3}>[ \t]?)* {0,3}(`{3,}|~{3,})([^\r\n]*)/y;
	const slug = /[a-z0-9]+(?:-[a-z0-9]+)*(?![A-Za-z0-9_-])/y;
	const prose: (ParsedMention | BacktickRun)[] = [];
	const lastRun = new Map<number, number>();
	let fence: string | undefined;

	function finishProse() {
		let inlineWidth = 0;
		for (const token of prose) {
			if ("width" in token) {
				if (inlineWidth) {
					if (inlineWidth === token.width) inlineWidth = 0;
				} else if ((lastRun.get(token.openingWidth) ?? -1) > token.start) {
					inlineWidth = token.openingWidth;
				}
			} else if (!inlineWidth && !seen.has(token.name)) {
				seen.add(token.name);
				mentions.push(token);
			}
		}
		prose.length = 0;
		lastRun.clear();
	}

	for (let cursor = 0; cursor < text.length; cursor++) {
		const char = text[cursor];
		const previous = text[cursor - 1];
		if (
			cursor === 0 ||
			previous === "\n" ||
			(previous === "\r" && char !== "\n")
		) {
			fenceLine.lastIndex = cursor;
			const candidate = fenceLine.exec(text);
			const delimiter = candidate?.[1];
			const tail = candidate?.[2] ?? "";
			if (
				delimiter &&
				(fence || delimiter.startsWith("~") || !tail.includes("`"))
			) {
				if (!fence) {
					finishProse();
					fence = delimiter;
				} else if (delimiter.startsWith(fence) && !tail.trim()) {
					fence = undefined;
				}
				cursor = fenceLine.lastIndex - 1;
				continue;
			}
		}
		if (fence) continue;

		if (char === "`") {
			const start = cursor;
			while (text[cursor + 1] === "`") cursor++;
			const width = cursor - start + 1;
			let escapeStart = start;
			while (text[escapeStart - 1] === "\\") escapeStart--;
			const openingWidth = width - ((start - escapeStart) % 2);
			prose.push({ start, width, openingWidth });
			lastRun.set(width, start);
			continue;
		}
		if (char !== "$" || !hasMentionBoundary(text, cursor)) continue;

		const start = cursor;
		slug.lastIndex = start + 1;
		const name = slug.exec(text)?.[0];
		if (!name) continue;
		const end = slug.lastIndex;
		cursor = end - 1;
		prose.push({ name, raw: text.slice(start, end), start, end });
	}

	finishProse();
	return mentions;
}
