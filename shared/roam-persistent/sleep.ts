import { int, obj } from "@earendil-works/pi-roam/v1";
import { InboxDoc } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	MAX_SLEEP_SECONDS,
	SLEEP_DESCRIPTION,
	SLEEP_RANGE_ERROR,
} from "../persistent/sleep-contract.ts";

export function persistentSleep(
	active: () => boolean,
	listeners: Set<() => void>,
) {
	return defineTool({
		name: "sleep",
		description: SLEEP_DESCRIPTION,
		direct: true,
		scope: "main",
		callers: ["model"],
		replay: "unsafe",
		parameters: obj({ seconds: int({ min: 1, max: MAX_SLEEP_SECONDS }) }),
		// Durable otherwise coerces fractional seconds before execution.
		prepareArguments(input) {
			if (
				!input ||
				typeof input !== "object" ||
				!("seconds" in input) ||
				typeof input.seconds !== "number" ||
				!Number.isInteger(input.seconds) ||
				input.seconds < 1 ||
				input.seconds > MAX_SLEEP_SECONDS
			)
				throw new Error(SLEEP_RANGE_ERROR);
			return { ...input, seconds: input.seconds };
		},
		async execute({ seconds }, api, ctx) {
			if (!active()) throw new Error("Persistent mode is off");
			const inbox = await api.watchDoc(InboxDoc, api.conversationId, ctx);
			if (!inbox) throw new Error("Conversation unavailable");
			const signal = ctx.abortSignal;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const { promise, resolve } = Promise.withResolvers<void>();
			const abort = () => resolve();
			const retire = () => {
				if (!active()) resolve();
			};
			listeners.add(retire);
			try {
				const check = () => {
					if (inbox.value.items.length) resolve();
				};
				inbox.start(async () => check());
				check();
				retire();
				signal?.addEventListener("abort", abort, { once: true });
				signal?.throwIfAborted();
				timer = setTimeout(resolve, seconds * 1000);
				const closed = await Promise.race([promise, inbox.closed]);
				signal?.throwIfAborted();
				if (closed) throw new Error("Conversation unavailable");
				const items = inbox.value.items;
				return {
					output: [
						{
							type: "text" as const,
							text:
								items.length || !active()
									? "Sleep interrupted"
									: "Timer expired",
						},
					],
					control: {
						terminate: !active() || items.some((i) => i.mode === "followUp"),
					},
				};
			} finally {
				listeners.delete(retire);
				clearTimeout(timer);
				signal?.removeEventListener("abort", abort);
				await inbox.stop();
			}
		},
	});
}
