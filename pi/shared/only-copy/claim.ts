import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * A bundle can bring an extension beside its own install. The first copy to load
 * runs. Answers false in every other one, which should then register nothing.
 * Copies only share the event bus: Pi gives each its own `events` object.
 */
export function claimOnlyCopy(pi: ExtensionAPI, name: string): boolean {
	const channel = name + ":loaded";
	const question = { taken: false };
	pi.events.emit(channel, question);
	if (question.taken) return false;
	const release = pi.events.on(channel, (value) => {
		(value as typeof question).taken = true;
	});
	pi.on("session_shutdown", release);
	return true;
}
