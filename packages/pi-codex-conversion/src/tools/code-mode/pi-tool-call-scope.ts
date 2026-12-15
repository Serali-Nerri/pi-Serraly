import type {
	ExtensionAPI,
	ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { shellObservation } from "../exec/wait.ts";

type ExecuteTool = ExtensionToolContext["executeTool"];

/** Pi retires nested-call IDs when the outer result returns. Drain calls before
 * returning a yield; later calls wait for the next exec/wait observation. */
export class PiToolCallScope {
	private accepting = true;
	private readonly pending = new Set<ReturnType<ExecuteTool>>();
	private readonly context: ExtensionToolContext;
	private readonly signal: AbortSignal | undefined;
	private readonly yieldRequest = new AbortController();
	private unsubscribe?: () => void;

	get yieldSignal(): AbortSignal {
		return this.yieldRequest.signal;
	}

	observeSteering(pi: ExtensionAPI): void {
		// Pi emits input before downstream handlers can consume it. Its public
		// pending bit includes follow-ups, so require an unambiguous empty →
		// queued transition after this input, never an already occupied queue.
		let check: ReturnType<typeof setImmediate> | undefined;
		const off = pi.on("input", (event, ctx) => {
			// A second input can arrive after Pi queued the first steer but
			// before its check runs. Leave that check intact.
			if (ctx.hasPendingMessages()) return;
			clearImmediate(check);
			if (event.streamingBehavior !== "steer") return;
			check = setImmediate(() => {
				if (ctx.hasPendingMessages()) this.yieldRequest.abort();
			});
		});
		this.unsubscribe = () => {
			off();
			clearImmediate(check);
		};
	}

	constructor(context: ExtensionToolContext, signal?: AbortSignal) {
		this.context = context;
		this.signal = signal;
	}

	run(
		...[name, args, options]: Parameters<ExecuteTool>
	): ReturnType<ExecuteTool> | undefined {
		if (!this.accepting) return undefined;
		if (typeof this.context.executeTool !== "function")
			throw new Error("Pi nested tool execution is unavailable");
		const signals = [this.signal, options?.signal].filter(
			(signal): signal is AbortSignal => Boolean(signal),
		);
		const pending = shellObservation
			.run(this.yieldSignal, () =>
				this.context.executeTool(name, args, {
					...options,
					...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
				}),
			)
			.finally(() => this.pending.delete(pending));
		this.pending.add(pending);
		return pending;
	}

	async close(): Promise<void> {
		this.accepting = false;
		await Promise.allSettled(this.pending);
		this.unsubscribe?.();
	}
}
