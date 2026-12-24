import { setTimeout as delay } from "node:timers/promises";
import {
	defineTool,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { compile, int, obj, type Static } from "@earendil-works/pi-schema";
import {
	CUSTOM_DEVELOPER_MESSAGE_CHANNEL,
	DEVELOPER_MESSAGE_CHANNEL,
	isDeveloperMessageRequest,
} from "@howaboua/pi-codex-wire/developer-delivery";
import {
	MAX_SLEEP_SECONDS,
	SLEEP_DESCRIPTION,
	SLEEP_RANGE_ERROR,
} from "../persistent/sleep-contract.ts";

const parameters = obj({
	seconds: int({ minimum: 1, maximum: MAX_SLEEP_SECONDS }),
});
const request = compile(parameters);

export function registerPersistentSleep(
	pi: ExtensionAPI,
): (enabled: boolean) => void {
	let run: SleepRun | undefined;
	let registered = false;
	const sleep = createSleepTool(() => run);

	// A developer steer is delivered at the next turn. User input hooks
	// can span turn boundaries, including the first turn's preparation.
	pi.on("turn_start", () => {
		if (run?.wake.signal.aborted) run.wake = new AbortController();
	});
	pi.on("agent_settled", () => {
		if (run?.input.signal.aborted) run = new SleepRun();
	});
	pi.on("input", ({ streamingBehavior }) => {
		if (streamingBehavior) run?.input.abort();
	});
	// Pi's pending count covers user messages, not custom developer steers.
	const onDelivery = (request: unknown) => {
		if (
			run &&
			isDeveloperMessageRequest(request) &&
			request.options?.deliverAs !== "nextTurn" &&
			request.options?.triggerTurn !== false
		)
			run.wake.abort();
	};
	const off = [
		pi.events.on(DEVELOPER_MESSAGE_CHANNEL, onDelivery),
		pi.events.on(CUSTOM_DEVELOPER_MESSAGE_CHANNEL, onDelivery),
	];
	pi.on("session_shutdown", () => {
		run?.wake.abort();
		run = undefined;
		for (const dispose of off) dispose();
	});

	return (enabled) => {
		if (!enabled && !run) return;
		// Registering a tool reapplies --tools. Preserve the live selection instead.
		const active = pi.getActiveTools();
		if (enabled) {
			if (active.includes(sleep.name)) return;
			if (!run) {
				if (
					!registered &&
					pi.getAllTools().some((tool) => tool.name === sleep.name)
				)
					return;
				run = new SleepRun();
				pi.registerTool(sleep);
				registered = true;
			}
			pi.setActiveTools([...active, sleep.name]);
		} else {
			run?.wake.abort();
			run = undefined;
			// Hidden prevents a later registry refresh from reviving sleep.
			pi.registerTool({ ...sleep, exposure: "hidden" });
			pi.setActiveTools(active.filter((name) => name !== sleep.name));
		}
	};
}

class SleepRun {
	readonly input = new AbortController();
	wake = new AbortController();

	async wait(
		seconds: number,
		signal: AbortSignal | undefined,
		ctx: ExtensionContext,
	) {
		const stop = signal
			? AbortSignal.any([signal, this.wake.signal])
			: this.wake.signal;
		const deadline = performance.now() + seconds * 1000;
		while (!stop.aborted && !ctx.hasPendingMessages()) {
			const remaining = deadline - performance.now();
			if (remaining <= 0) break;
			// Input hooks run before enqueue and may consume the message. Only
			// watch for admission after input arrives, never during a quiet sleep.
			const checkingQueue = this.input.signal.aborted;
			const next = checkingQueue
				? stop
				: AbortSignal.any([stop, this.input.signal]);
			try {
				await delay(
					checkingQueue ? Math.min(100, remaining) : remaining,
					undefined,
					{ signal: next },
				);
			} catch (error) {
				if (!next.aborted) throw error;
			}
		}
		signal?.throwIfAborted();
	}
}

function createSleepTool(getRun: () => SleepRun | undefined) {
	return defineTool({
		name: "sleep",
		label: "Sleep",
		description: SLEEP_DESCRIPTION,
		// Keep the timer outside Code, VM and TS cells and their yield limits.
		exposure: "model-only",
		defaultActive: false,
		parameters,
		prepareArguments(input) {
			// Pi's integer coercion truncates fractions, including above the limit.
			if (!request.check(input)) throw new Error(SLEEP_RANGE_ERROR);
			return input;
		},
		async execute(
			_id,
			{ seconds }: Static<typeof parameters>,
			signal,
			_update,
			ctx,
		) {
			const run = getRun();
			if (!run) throw new Error("Persistent mode is off");
			await run.wait(seconds, signal, ctx);
			const retired = getRun() !== run;
			const pending = !retired && ctx.hasPendingMessages();
			const text =
				run.wake.signal.aborted || pending
					? "Sleep interrupted"
					: "Timer expired";
			// A queued follow-up runs only after the current tool loop ends.
			return {
				content: [{ type: "text", text }],
				details: {},
				terminate: retired || pending,
			};
		},
	});
}
