/** Psychoscript cells. Types are syntax only. */
export const PSYCHOSCRIPT_ENVIRONMENT: string =
	"exec=one confined TS session; types erased, unchecked; top-level bindings persist and may redeclare; large idle bindings spill to disk; no enum/decorators/imports/Node/fetch/timers";

/** Source rules every exec description repeats, whichever globals the host supplies. */
export function execSourceDescription(
	language: "TypeScript" | "JavaScript",
	globals: string,
) {
	return (
		`Raw ${language} source ONLY for computation and tool calls. No Markdown fences
Optional first line: // @exec: {"yield_time_ms": 10000, "max_output_tokens": 1000}
Defaults: 30000 ms, 10000 tokens
MUST await all tools.* calls. Bare values discarded. Emit via text(value), content(value) for {type} blocks` +
		globals
	);
}

export function cellGuidelines({
	typescript,
}: {
	typescript: boolean;
}): string[] {
	const short = typescript ? "TS" : "JS";
	return [
		"Reuse verified bindings only",
		`${short} calls: bind complex strings first; avoid template literals when content has backticks, escapes, or interpolation→line array or non-colliding quotes; check quotes, commas, delimiters`,
		`${short}→compute, transform, orchestrate tools; batch related calls, branch/loop on results; text()→outcome, blocker or decision`,
	];
}

export function shellGuidance(nested = false): string {
	const tool = nested ? "tools.write_stdin" : "write_stdin";
	return `Exit auto-reported. Don’t poll. ${tool}: read/send/stop${nested ? " (session_id, not wait)" : ""}.`;
}

export function formatRunningShellGuidance(
	sessionIds: readonly number[],
): string {
	const label = sessionIds.length === 1 ? "Session" : "Sessions";
	return `${label} ${sessionIds.join(", ")} running. ${shellGuidance(true)}`;
}
