import type { Diagnostic } from "psychoscript";

// The parser clips long lines before drawing its caret. Its padding indexes
// the displayed excerpt, not the original source. Keep the marker inline so
// wrapping a narrow transcript cannot detach it from the offending token.
function parseExcerpt(frame: string) {
	const match = /^> \d+ \| (.*)\n +\| ([ \t]*)\^$/m.exec(frame);
	if (!match) return "";
	const source = match[1]!.replaceAll("\t", " ");
	if (!source.trim()) return "";
	const cursor = match[2]!.length;
	const left = Array.from(source.slice(0, cursor).trimStart());
	const right = Array.from(source.slice(cursor).trimEnd());
	const before = Math.max(10, 21 - right.length);
	const after = Math.max(11, 21 - left.length);
	return (
		(left.length > before ? "…" : "") +
		left.slice(-before).join("") +
		"▸" +
		right.slice(0, after).join("") +
		(right.length > after ? "…" : "")
	);
}

export function formatCellDiagnostic(error: Diagnostic): string {
	let message = error.message || error.kind;
	if (error.kind === "ParseError" && error.location) {
		const { line, column } = error.location;
		const position = String(line) + ":" + column;
		const [reason, frame] = message.split("\n    at <program>:" + position, 2);
		const excerpt = frame && parseExcerpt(frame);
		message =
			reason!.replace(
				/\. Code must be plain JavaScript written as a program body\.$/,
				"",
			) +
			"\n" +
			position +
			(excerpt ? "  " + excerpt : "");
	} else {
		message = message
			.replace(/^Error: /, "")
			.replace(/^    at (.*)<program>:(\d+:\d+\)?)$/gm, "at $1$2");
	}
	if (error.suggestions?.length)
		message += "\nSuggestions: " + error.suggestions.join(", ");
	return message || error.kind;
}
