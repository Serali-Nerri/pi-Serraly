import { lookupFolding } from "unicode-case-folding";

const NON_ASCII = /[\u0080-\uffff]/;
const NON_ASCII_CODEPOINT = /\P{ASCII}/gu;
const ASCII_UPPER = /[A-Z]+/g;
const REGEX_META = /[.*+?^${}()|[\]\\]/g;

/** Exact Unicode case folding with a native ASCII fast path. */
export function fastCaseFold(input: string): string {
	if (!NON_ASCII.test(input)) return input.toLowerCase();
	const nonAsciiFolded = input.replace(NON_ASCII_CODEPOINT, (char) => {
		const mapped = lookupFolding(char.codePointAt(0)!);
		return mapped ? String.fromCodePoint(...mapped) : char;
	});
	return nonAsciiFolded.replace(ASCII_UPPER, (run) => run.toLowerCase());
}

function hasAsciiFolding(text: string, start: number): boolean {
	for (let i = start; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 0x80) continue;
		const cp = text.codePointAt(i)!;
		if (cp > 0xffff) i++;
		const mapped = lookupFolding(cp);
		if (mapped) {
			for (let j = 0; j < mapped.length; j++) {
				if (mapped[j]! < 0x80) return true;
			}
		}
	}
	return false;
}

export interface CaseFoldMatcher {
	readonly foldedQuery: string;
	readonly hasNewline: boolean;
	matches(text: string): boolean;
}

/** Exact case-folded substring matcher with zero-allocation ASCII fast paths. */
export function createCaseFoldMatcher(query: string): CaseFoldMatcher {
	const foldedQuery = fastCaseFold(query);
	const hasNewline = foldedQuery.includes("\n");
	if (!foldedQuery) {
		return { foldedQuery, hasNewline: false, matches: () => true };
	}
	const asciiQuery = !NON_ASCII.test(foldedQuery);
	// Long literal queries can exceed V8's compiled RegExp size limit.
	if (asciiQuery && foldedQuery.length <= 4096) {
		// Non-unicode /i only folds ASCII A-Z <-> a-z for ASCII patterns (ECMA-262 Canonicalize).
		const asciiRegex = new RegExp(foldedQuery.replace(REGEX_META, "\\$&"), "i");
		return {
			foldedQuery,
			hasNewline,
			matches(text: string): boolean {
				if (asciiRegex.test(text)) return true;
				const firstNonAscii = text.search(NON_ASCII);
				if (firstNonAscii < 0) return false;
				if (!hasAsciiFolding(text, firstNonAscii)) return false;
				return fastCaseFold(text).includes(foldedQuery);
			},
		};
	}
	return {
		foldedQuery,
		hasNewline,
		matches(text: string): boolean {
			if (!asciiQuery && !NON_ASCII.test(text)) return false;
			return fastCaseFold(text).includes(foldedQuery);
		},
	};
}
