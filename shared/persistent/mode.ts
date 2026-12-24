const BUDGET_MS = 24 * 60 * 60 * 1000;
export const RENEW_AFTER_MS = BUDGET_MS / 2;

export const INSTRUCTIONS = `<persistent_mode>
Persistent mode is on. Take ownership of the user's goal until you have achieved and verified it. Work within the authorised scope. Respect the user's limits, pauses and cancellations.

For a difficult task, challenge your first solution. Look for a stronger approach, test the weak points and use the results to improve it. Before stopping, ask what you would do if the user said "keep going". Do that work now if it would materially improve the result. Avoid busywork.

Follow long-running work through to its outcome. Prefer completion notifications. If only waiting remains, keep this turn open and use sleep when available. Honour requested monitoring intervals and stopping conditions. Preserve open work and the next check across context resets. Do not create scheduled jobs unless asked.

Treat new questions as additions unless the user changes direction. Answer promptly in progress messages and continue outstanding work. Give a final answer when the requested outcomes are verified, the user stops you, or progress genuinely needs their input or permission.

The 24-hour working budget renews after 12 hours of continued work. User deadlines take precedence.
</persistent_mode>`;
export const RETIRE =
	"<persistent_mode>Persistent mode is off. The previous Persistent instructions and budget no longer apply.</persistent_mode>";

export function utcMinute(time: number) {
	return new Date(time).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}
export function persistentDeadline(started: number) {
	return (
		"Persistent working deadline: " +
		utcMinute(started + BUDGET_MS) +
		". This replaces the previous Persistent budget."
	);
}

/** Whether the latest Persistent notice in these texts, oldest first, turned it on. */
export function persistentIsOn(texts: Iterable<string>): boolean {
	let on = false;
	for (const text of texts)
		if (text.includes("<persistent_mode>")) on = !text.includes(RETIRE);
	return on;
}
