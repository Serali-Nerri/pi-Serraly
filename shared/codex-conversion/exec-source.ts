export const MAX_EXEC_OUTPUT_TOKENS = 100_000;
export const DEFAULT_EXEC_OUTPUT_TOKENS = 10_000;
export const DEFAULT_EXEC_YIELD_MS = 30_000;
export const DEFAULT_WAIT_MS = 10_000;
const MIN_ADAPTIVE_WAIT_MS = 5_000;
const MAX_ADAPTIVE_WAIT_MS = 1_800_000;

export const TRUNCATION_NOTICE =
	"[Output truncated; later results may be missing. Narrow reads; retry discovery in its own cell. NEVER repeat side effects for output]";

export function runningCellStatus(id: string) {
	return `Exec cell "${id}" running. Call wait once near expected completion. Do not loop short waits or run a shell sleep.`;
}

/** Repeated waits on one cell back off instead of spending a model turn on each check. */
export function adaptiveWaitMs(
	requestedMs: number,
	previousIncompleteWaits: number,
): number {
	const multiplier = 2 ** previousIncompleteWaits;
	const grown = requestedMs * multiplier * 2;
	const adaptive = Math.min(
		MAX_ADAPTIVE_WAIT_MS,
		Math.max(MIN_ADAPTIVE_WAIT_MS * multiplier, grown),
	);
	return Math.max(requestedMs, adaptive);
}

export function parseExecSource(source: string): {
	code: string;
	yieldTimeMs: number | null;
	maxOutputTokens: number | null;
} {
	if (!source.trim()) throw new Error("exec requires non-empty source");
	const [first, ...rest] = source.split("\n");
	const trimmed = first?.trimStart() ?? "";
	if (!trimmed.startsWith("// @exec:"))
		return {
			code: source,
			yieldTimeMs: null,
			maxOutputTokens: null,
		};
	if (rest.join("\n").trim() === "")
		throw new Error("exec pragma must be followed by source");
	const options = JSON.parse(
		trimmed.slice("// @exec:".length).trim(),
	) as Record<string, unknown>;
	for (const key of Object.keys(options))
		if (key !== "yield_time_ms" && key !== "max_output_tokens")
			throw new Error(`Unsupported exec pragma field: ${key}`);
	return {
		code: rest.join("\n"),
		yieldTimeMs: parseInteger(options["yield_time_ms"], "yield_time_ms"),
		maxOutputTokens: parseInteger(
			options["max_output_tokens"],
			"max_output_tokens",
			1,
			MAX_EXEC_OUTPUT_TOKENS,
		),
	};
}

function parseInteger(
	value: unknown,
	name: string,
	minimum = 0,
	maximum = Number.MAX_SAFE_INTEGER,
): number | null {
	if (value === undefined) return null;
	if (
		!Number.isSafeInteger(value) ||
		Number(value) < minimum ||
		Number(value) > maximum
	)
		throw new Error(
			`${name} must be a safe integer from ${minimum} to ${maximum}`,
		);
	return Number(value);
}
