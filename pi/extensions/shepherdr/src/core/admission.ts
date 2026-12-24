type Lane = "launch" | "bulk";
const LANE_LIMITS: Record<Lane, number> = { launch: 4, bulk: 8 };
const MAX_WAITING = 64;
const ADMISSION_TIMEOUT_MS = 90_000;

interface Waiting {
	resolve(): void;
	reject(error: Error): void;
}

/** In-process lane limiter bounding concurrent launches and saved-session reads. */
export class CoreAdmission {
	private readonly lifetime = new AbortController();
	private readonly lanes: Record<Lane, { active: number; queue: Waiting[] }> = {
		launch: { active: 0, queue: [] },
		bulk: { active: 0, queue: [] },
	};
	private ended: Error | undefined;

	constructor(_core?: string, _destination?: string) {}

	close(): void {
		if (this.ended) return;
		const error = new Error("Agent connection closed");
		this.ended = error;
		this.lifetime.abort(error);
		for (const lane of [this.lanes.launch, this.lanes.bulk]) {
			for (const waiter of lane.queue.splice(0)) waiter.reject(error);
		}
	}

	private waitingCount(): number {
		return this.lanes.launch.queue.length + this.lanes.bulk.queue.length;
	}

	private release(lane: Lane): void {
		const state = this.lanes[lane];
		state.active = Math.max(0, state.active - 1);
		while (state.active < LANE_LIMITS[lane] && state.queue.length > 0) {
			const next = state.queue.shift()!;
			state.active += 1;
			next.resolve();
		}
	}

	/** Deadline is for admission only. Execution owns its existing cancellation/timeout. */
	async run<T>(
		lane: Lane,
		execute: () => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> {
		signal?.throwIfAborted();
		if (this.ended) throw this.ended;
		const state = this.lanes[lane];
		if (state.active >= LANE_LIMITS[lane]) {
			if (this.waitingCount() >= MAX_WAITING)
				throw new Error(
					"Agent operation could not start: concurrent operation limit reached",
				);
			const admission = AbortSignal.any([
				this.lifetime.signal,
				AbortSignal.timeout(ADMISSION_TIMEOUT_MS),
				...(signal ? [signal] : []),
			]);
			let settled = false;
			await new Promise<void>((resolve, reject) => {
				const waiter: Waiting = {
					resolve: () => {
						if (settled) {
							this.release(lane);
							return;
						}
						settled = true;
						admission.removeEventListener("abort", abort);
						resolve();
					},
					reject: (error) => {
						if (settled) return;
						settled = true;
						admission.removeEventListener("abort", abort);
						reject(error);
					},
				};
				const abort = () => {
					const index = state.queue.indexOf(waiter);
					if (index >= 0) state.queue.splice(index, 1);
					waiter.reject(
						new Error(
							admission.reason?.name === "TimeoutError"
								? "Agent operation could not start before its deadline"
								: "Agent operation cancelled before starting",
							{ cause: admission.reason },
						),
					);
				};
				state.queue.push(waiter);
				admission.addEventListener("abort", abort, { once: true });
				if (admission.aborted) abort();
			});
		} else {
			state.active += 1;
		}
		try {
			return await execute();
		} finally {
			this.release(lane);
		}
	}
}
