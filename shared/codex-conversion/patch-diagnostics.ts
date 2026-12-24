export const MAX_DIAGNOSTIC_FILE_BYTES = 512 * 1024;
export const UNCLOSED_NUMBERED_HEADER = /^-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?$/;
export const UNCLOSED_NUMBERED_HINT =
	"Hint: close numbered headers with @@, e.g. @@ -5,6 +5,7 @@.";

export const ADD_FILE_HINT =
	"every content line in *** Add File must start with '+'.";

function tokens(line: string): Set<string> {
	return new Set(line.match(/[A-Za-z0-9_]+/g));
}

function findAnchor(
	lines: readonly string[],
	expected: readonly string[],
): number | undefined {
	const candidates = expected
		.slice(0, 12)
		.map((line, offset) => ({ text: line.trim(), offset }))
		.filter(({ text }) => text.length > 0);
	if (!candidates.length) return undefined;
	const anchor = candidates.reduce((a, b) =>
		b.text.length > a.text.length ? b : a,
	);
	let best: number | undefined;
	let score = 0;
	for (const [i, line] of lines.entries()) {
		if (line.trim() !== anchor.text) continue;
		const start = Math.max(0, i - anchor.offset);
		let matches = 0;
		for (const { text, offset } of candidates) {
			if (lines[start + offset]?.trim() === text) matches++;
		}
		if (matches > score) {
			score = matches;
			best = start;
		}
	}
	if (best !== undefined) return best;

	const wanted = tokens(anchor.text);
	if (wanted.size < 2) return undefined;
	for (const [i, line] of lines.entries()) {
		let hits = 0;
		for (const token of tokens(line)) if (wanted.has(token)) hits++;
		if (hits >= 2 && hits / wanted.size >= 0.4 && hits > score) {
			score = hits;
			best = Math.max(0, i - anchor.offset);
		}
	}
	return best;
}

function whitespaceHint(
	actual: readonly string[],
	expected: readonly string[],
): string | undefined {
	const visible = actual.map((line) => line.trim());
	let mismatch = false;
	for (const line of expected) {
		const text = line.trim();
		if (!text) continue;
		const match = actual[visible.indexOf(text)];
		if (!match) continue;
		const before = /^[\t ]*/.exec(line)?.[0] ?? "";
		const after = /^[\t ]*/.exec(match)?.[0] ?? "";
		if (before === after) continue;
		if (after.includes("\t") && !before.includes("\t"))
			return "Whitespace mismatch: file uses tabs; patch used spaces.";
		if (!after.includes("\t") && before.includes("\t"))
			return "Whitespace mismatch: file uses spaces; patch used tabs.";
		mismatch = true;
	}
	return mismatch
		? "Indentation mismatch: leading whitespace differs from file."
		: undefined;
}

export function clipPatchLine(line: string): string {
	return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}

export function nearbyLines(
	lines: readonly string[],
	expected: readonly string[],
): string | undefined {
	const anchor = findAnchor(lines, expected);
	if (anchor === undefined) return undefined;
	const start = Math.max(0, anchor - 1);
	const span = Math.min(9, Math.max(expected.length + 2, 6));
	const actual = lines.slice(start, start + span);
	const hint = whitespaceHint(actual, expected);
	return [
		`Actual lines ${start + 1}–${start + actual.length}:`,
		...actual.map((line, i) => `${start + i + 1}: ${clipPatchLine(line)}`),
		...(hint ? [hint] : []),
	].join("\n");
}

export function buildPartialFailureMessage(
	result: { changedFiles: readonly string[]; fuzz: number },
	failedTargetSummary: string,
	cause: string,
): string {
	const lines = [
		failedTargetSummary
			? `apply_patch partially failed while patching ${failedTargetSummary}`
			: "apply_patch partially failed",
	];
	if (result.changedFiles.length > 0) {
		lines.push(`Changed paths: ${result.changedFiles.join(", ")}`);
	}
	lines.push(
		result.fuzz > 0
			? "Change details may be incomplete. Inspect affected paths before retrying unfinished edits."
			: failedTargetSummary
				? "Later sections did not run. MUST inspect the failed target before retrying unfinished edits."
				: "Later sections did not run. Inspect the failed target before retrying unfinished edits.",
		cause,
	);
	return lines.join("\n");
}

export function buildPatchFailureMessage(
	cause: string,
	label: string,
	recovery: "retry" | "read" | undefined,
	readTarget = label,
): string {
	const subject = label ? ` while patching ${label}` : "";
	const message = `apply_patch failed${subject}: ${cause}`;
	if (!recovery) return message;
	const target = readTarget || "the failed file";
	return recovery === "retry"
		? `${message}\nRecovery: retry the failed edit against actual file lines (or read ${target} if more context is needed)`
		: `${message}\nRecovery: MUST read ${target} and retry only the failed edit against current contents`;
}
