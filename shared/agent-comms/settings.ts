// Hour presets reserve five minutes. Pi also reads legacy 5/15-minute values.
export const IDLE_MINUTES = [0, 25, 55, 115, 355, 715] as const;
export const IDLE_ROLLOVER_PRESETS = [
	0,
	5,
	15,
	...IDLE_MINUTES.slice(1),
] as const;
export const ROLLOVER_TAILS = ["off", "conversation", "full"] as const;
export const TASK_BOUNDARY_PRESETS = [
	0, 64_000, 128_000, 250_000, 500_000, 750_000,
] as const;

/** What Notes starts with, and what the recommended settings go back to. */
export const RECOMMENDED_NOTES = {
	normalCompaction: false,
	rankedHistorySearch: true,
	noteSaveMarkers: true,
	shareSubagentContext: true,
	newWindowRequests: "unrestricted",
	taskCompletionRollover: true,
	idleMinutes: 115,
	rolloverTail: "conversation",
	taskBoundaryReminder: 128_000,
} as const;
