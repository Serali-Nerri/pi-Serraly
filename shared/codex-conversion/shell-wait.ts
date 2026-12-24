const MIN_YIELD_TIME_MS = 250;
const MIN_NON_INTERACTIVE_EXEC_YIELD_TIME_MS = 5_000;
const MIN_EMPTY_WRITE_YIELD_TIME_MS = 30_000;
const MAX_YIELD_TIME_MS = 30_000;
export const MAX_EXEC_YIELD_TIME_MS = 1_800_000;
export const DEFAULT_EXEC_YIELD_TIME_MS = 10_000;
export const DEFAULT_WRITE_YIELD_TIME_MS = 250;
export const DEFAULT_MAX_EMPTY_WRITE_YIELD_TIME_MS = 1_800_000;

function clampYieldTime(
	yieldTimeMs: number | undefined,
	fallback: number,
): number {
	return Math.min(
		MAX_YIELD_TIME_MS,
		Math.max(MIN_YIELD_TIME_MS, yieldTimeMs ?? fallback),
	);
}

export function normalizeMinNonInteractiveExecYieldTime(
	value: number | undefined,
): number {
	return Math.min(
		MAX_EXEC_YIELD_TIME_MS,
		Math.max(
			MIN_YIELD_TIME_MS,
			value ?? MIN_NON_INTERACTIVE_EXEC_YIELD_TIME_MS,
		),
	);
}

export function normalizeMinEmptyWriteYieldTime(
	value: number | undefined,
): number {
	return Math.min(
		MAX_YIELD_TIME_MS,
		Math.max(MIN_YIELD_TIME_MS, value ?? MIN_EMPTY_WRITE_YIELD_TIME_MS),
	);
}

export function clampExecYieldTime(
	yieldTimeMs: number | undefined,
	fallback: number,
	isInteractive: boolean,
	minNonInteractiveExecYieldTimeMs = MIN_NON_INTERACTIVE_EXEC_YIELD_TIME_MS,
	maxYieldTimeMs = MAX_EXEC_YIELD_TIME_MS,
): number {
	const value = Math.min(
		maxYieldTimeMs,
		Math.max(MIN_YIELD_TIME_MS, yieldTimeMs ?? fallback),
	);
	return isInteractive
		? value
		: Math.min(
				maxYieldTimeMs,
				Math.max(minNonInteractiveExecYieldTimeMs, value),
			);
}

export function clampWriteYieldTime(
	yieldTimeMs: number | undefined,
	fallback: number,
	isEmptyPoll: boolean,
	minEmptyWriteYieldTimeMs = MIN_EMPTY_WRITE_YIELD_TIME_MS,
	maxEmptyWriteYieldTimeMs = DEFAULT_MAX_EMPTY_WRITE_YIELD_TIME_MS,
): number {
	return isEmptyPoll
		? Math.min(
				maxEmptyWriteYieldTimeMs,
				Math.max(minEmptyWriteYieldTimeMs, yieldTimeMs ?? fallback),
			)
		: clampYieldTime(yieldTimeMs, fallback);
}

export function growEmptyPollYield(
	currentMs: number,
	maximumMs = DEFAULT_MAX_EMPTY_WRITE_YIELD_TIME_MS,
): number {
	return Math.min(maximumMs, currentMs * 2);
}
