import assert from "node:assert/strict";
import test from "node:test";
import type { RecapConfig } from "../src/config.ts";
import { RecapController } from "../src/controller.ts";
import type { Recap } from "../src/prompt.ts";

type Outcome = "resolve" | "reject";

type Request = PromiseWithResolvers<Recap> & {
	id: number;
	history: string;
	signal: AbortSignal;
	recap: Recap;
	pending: boolean;
};

function fixture(completed = 3, config: Partial<RecapConfig> = {}) {
	let now = 0;
	let timerChanges = 0;
	let clears = 0;
	const host = { completed, idle: true };
	type Timer = { at: number; callback: () => void };
	const timers = new Set<Timer>();
	const requests: Request[] = [];
	const loading: boolean[] = [];
	const widgets: Recap[] = [];
	const notices: { message: string; level: "info" | "error" }[] = [];
	const controller = new RecapController(
		{
			auto: true,
			idleMinutes: 1 / 60,
			minTurns: 3,
			minTurnsBetweenRecaps: 2,
			recapModel: null,
			...config,
		},
		{
			now: () => now,
			schedule(callback, delay) {
				const timer = { at: now + delay, callback };
				timers.add(timer);
				timerChanges++;
				return () => {
					timers.delete(timer);
					timerChanges++;
				};
			},
			isIdle: () => host.idle,
			history: () => ({
				completed: host.completed,
				text: `History through turn ${host.completed}`,
				empty: false,
			}),
			generate(history, signal) {
				const future = Promise.withResolvers<Recap>();
				const id = requests.length + 1;
				// This provider deliberately ignores abort and settles only when the test asks.
				requests.push({
					...future,
					id,
					history,
					signal,
					pending: true,
					recap: { summary: `Recap ${id}`, next_action: null },
				});
				return future.promise;
			},
			loading: (active) => {
				loading.push(active);
			},
			show: (recap) => {
				widgets.push(recap);
			},
			clear: () => {
				clears++;
			},
			notify: (message, level) => {
				notices.push({ message, level });
			},
		},
	);
	return {
		controller,
		host,
		requests,
		loading,
		widgets,
		notices,
		delays: () => [...timers].map((timer) => timer.at - now),
		effects: () => ({
			loading: loading.length,
			widgets: widgets.length,
			notices: notices.length,
			clears,
			timerChanges,
			requests: requests.length,
		}),
		lastRequest() {
			const request = requests.at(-1);
			assert.ok(request, "expected a generation request");
			return request;
		},
		tick(ms: number) {
			const target = now + ms;
			let callbacks = 0;
			for (;;) {
				let next: Timer | undefined;
				for (const timer of timers) {
					if (timer.at <= target && (!next || timer.at < next.at)) next = timer;
				}
				if (!next) break;
				assert.ok(++callbacks <= 100, "timer callbacks are spinning");
				now = next.at;
				timers.delete(next);
				timerChanges++;
				next.callback();
			}
			now = target;
		},
		async finish(request: Request, outcome: Outcome) {
			assert.ok(request.pending);
			request.pending = false;
			if (outcome === "resolve") request.resolve(request.recap);
			else request.reject(new Error("provider failed"));
			// The controller's continuation is already queued ahead of this await.
			await request.promise.catch(() => {});
		},
	};
}

test("auto waits for the turn and idle thresholds, then measures its delta from success", async () => {
	const f = fixture(2);
	f.tick(60_000);
	assert.equal(f.requests.length, 0);
	assert.deepEqual(f.delays(), []);

	f.host.completed = 3;
	f.controller.settled();
	f.tick(999);
	assert.equal(f.requests.length, 0);
	f.tick(1);
	const first = f.lastRequest();
	assert.equal(first.history, "History through turn 3");

	f.host.completed = 7;
	await f.finish(first, "resolve");
	assert.deepEqual(f.widgets, [first.recap]);

	f.host.completed = 8;
	f.controller.settled();
	f.tick(10_000);
	assert.equal(f.requests.length, 1);
	assert.deepEqual(f.delays(), []);

	f.host.completed = 9;
	f.controller.settled();
	f.tick(999);
	assert.equal(f.requests.length, 1);
	f.tick(1);
	assert.equal(f.requests.length, 2);
	assert.equal(f.lastRequest().history, "History through turn 9");
});

test("long idle delays rearm at the timeout cap without starting a recap early", () => {
	const idleMinutes = 36_000;
	const deadline = idleMinutes * 60_000;
	const cap = 2_147_483_647;
	const f = fixture(3, { idleMinutes });

	assert.deepEqual(f.delays(), [cap]);
	f.tick(cap);
	assert.equal(f.requests.length, 0);
	assert.deepEqual(f.delays(), [deadline - cap]);
	f.tick(deadline - cap - 1);
	assert.equal(f.requests.length, 0);
	f.tick(1);
	assert.equal(f.requests.length, 1);
	assert.deepEqual(f.delays(), []);
});

for (const resume of ["activity", "settled"] as const) {
	test(`a busy host at the idle deadline waits without spinning until ${resume}`, () => {
		const f = fixture();
		f.host.idle = false;
		f.tick(1_000);
		assert.equal(f.requests.length, 0);
		assert.deepEqual(f.delays(), []);

		f.host.idle = true;
		f.tick(60_000);
		assert.equal(f.requests.length, 0);
		f.controller[resume]();
		f.tick(999);
		assert.equal(f.requests.length, 0);
		f.tick(1);
		assert.equal(f.requests.length, 1);
	});
}

for (const outcome of ["resolve", "reject"] as const) {
	test(`a stale auto ${outcome} cannot affect a manual recap in flight`, async () => {
		const f = fixture();
		f.tick(1_000);
		const stale = f.lastRequest();
		f.controller.submitted();
		assert.equal(stale.signal.aborted, true);

		const manual = f.controller.manual();
		const current = f.lastRequest();
		assert.notEqual(stale, current);
		f.controller.activity();
		assert.equal(current.signal.aborted, false);
		assert.equal(f.loading.at(-1), true);
		await f.controller.manual();
		assert.equal(f.requests.length, 2);
		assert.deepEqual(f.notices, [
			{ message: "A recap is already being generated.", level: "info" },
		]);

		const before = f.effects();
		await f.finish(stale, outcome);
		assert.deepEqual(f.effects(), before);
		assert.deepEqual(f.widgets, []);
		assert.deepEqual(f.delays(), []);
		assert.equal(current.signal.aborted, false);
		assert.equal(f.loading.at(-1), true);

		await f.finish(current, "resolve");
		await manual;
		assert.deepEqual(f.widgets, [current.recap]);
		assert.equal(f.loading.at(-1), false);
	});
}

test("two auto failures get one 30-second retry and no further work until activity", async () => {
	const f = fixture();
	f.tick(1_000);
	const before = [...f.loading];
	await f.finish(f.lastRequest(), "reject");
	assert.deepEqual(f.delays(), [30_000]);
	f.tick(29_999);
	assert.equal(f.requests.length, 1);
	assert.deepEqual(f.loading, before);
	assert.equal(f.loading.at(-1), true);

	f.tick(1);
	assert.equal(f.requests.length, 2);
	assert.equal(f.loading.at(-1), true);
	await f.finish(f.lastRequest(), "reject");
	assert.equal(f.loading.at(-1), false);
	assert.deepEqual(f.notices, []);
	assert.deepEqual(f.widgets, []);
	assert.deepEqual(f.delays(), []);

	f.tick(10 * 30_000);
	assert.equal(f.requests.length, 2);
	f.controller.activity();
	f.tick(1_000);
	assert.equal(f.requests.length, 3);
});

for (const interrupt of ["manual", "dispose"] as const) {
	test(`${interrupt} cancels the pending auto retry`, async () => {
		const f = fixture();
		f.tick(1_000);
		await f.finish(f.lastRequest(), "reject");
		f.tick(15_000);
		assert.deepEqual(f.delays(), [15_000]);

		if (interrupt === "manual") {
			const manual = f.controller.manual();
			assert.equal(f.requests.length, 2);
			assert.deepEqual(f.delays(), []);
			f.tick(60_000);
			assert.equal(f.requests.length, 2);
			await f.finish(f.lastRequest(), "resolve");
			await manual;
			assert.equal(f.widgets.length, 1);
		} else {
			f.controller.dispose();
			const after = f.effects();
			f.tick(60_000);
			assert.deepEqual(f.effects(), after);
			assert.equal(f.loading.at(-1), false);
		}
		assert.deepEqual(f.delays(), []);
	});
}

test("a provider settling after disposal cannot mutate timers or UI", async () => {
	const f = fixture();
	f.tick(1_000);
	const stale = f.lastRequest();
	f.controller.dispose();
	assert.equal(stale.signal.aborted, true);
	const after = f.effects();
	await f.finish(stale, "resolve");
	f.tick(60_000);
	assert.deepEqual(f.effects(), after);
	assert.deepEqual(f.delays(), []);
});

test("recap request ownership and retry limits hold across seeded transitions", async (t) => {
	const seed = 96_499;
	let state = seed;
	const random = (limit: number) => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return (state >>> 0) % limit;
	};
	const f = fixture();
	const controller = f.controller;
	const asynchronous = [
		"tick",
		"tick",
		"tick",
		"resolveInflight",
		"rejectInflight",
		"rejectInflight",
		"toggleHostIdle",
		"manual",
	] as const;
	const live = [
		"activity",
		"submitted",
		"started",
		"settled",
		...asynchronous,
	] as const;
	const disposeAt = 300 + random(31);
	const steps = 380;
	const trace: string[] = [];
	let disposed: ReturnType<typeof f.effects> | undefined;
	let autoAttempts = 0;
	let sawRetry = false;
	let sawLateSettlement = false;
	for (let step = 0; step < steps; step++) {
		try {
			// The adapter drops its controller at disposal. Only the clock, provider
			// replies and the already-captured manual entry point can outlive it.
			const commands = disposed ? asynchronous : live;
			const command =
				step === disposeAt ? "dispose" : commands[random(commands.length)];
			assert.ok(command);
			const pending = f.requests.filter((request) => request.pending);
			const requestsBefore = f.requests.length;
			switch (command) {
				case "activity":
				case "submitted":
				case "started":
					trace.push(command);
					autoAttempts = 0;
					controller[command]();
					break;
				case "settled":
					f.host.completed += random(3);
					trace.push(`settled ${f.host.completed}`);
					// Settling while loading does not supersede a run or its pending retry.
					if (!f.loading.at(-1)) autoAttempts = 0;
					controller.settled();
					break;
				case "manual":
					trace.push(command);
					if (!pending.some((request) => !request.signal.aborted))
						autoAttempts = 0;
					void controller.manual();
					break;
				case "tick": {
					const ms = random(40_001);
					trace.push(`tick ${ms}`);
					f.tick(ms);
					autoAttempts += f.requests.length - requestsBefore;
					if (autoAttempts === 2) sawRetry = true;
					break;
				}
				case "resolveInflight":
				case "rejectInflight": {
					const request = pending[random(Math.max(1, pending.length))];
					trace.push(`${command} ${request?.id ?? "-"}`);
					if (request) {
						const outcome =
							command === "resolveInflight" ? "resolve" : "reject";
						if (outcome === "resolve" && !request.signal.aborted)
							autoAttempts = 0;
						await f.finish(request, outcome);
						if (disposed) sawLateSettlement = true;
					}
					break;
				}
				case "toggleHostIdle":
					f.host.idle = !f.host.idle;
					trace.push(`toggleHostIdle ${f.host.idle ? "idle" : "busy"}`);
					break;
				case "dispose":
					trace.push(command);
					controller.dispose();
					disposed = f.effects();
					break;
			}
			const active = f.requests.filter(
				(request) => request.pending && !request.signal.aborted,
			);
			assert.ok(active.length <= 1, "overlapping live requests");
			assert.ok(autoAttempts <= 2, "a cycle started more than one auto retry");
			if (disposed) {
				assert.equal(active.length, 0);
				assert.deepEqual(f.effects(), disposed);
				assert.deepEqual(f.delays(), []);
			}
			if (step === steps - 1) {
				assert.ok(sawRetry, "seed must exercise an auto retry");
				assert.ok(
					sawLateSettlement,
					"seed must settle an old request after disposal",
				);
			}
		} catch (error) {
			t.diagnostic(JSON.stringify({ seed, step, trace }));
			throw error;
		}
	}
});

test("a trimmed Notes window does not inherit an unreachable recap threshold", async () => {
	const f = fixture(20);
	f.tick(1_000);
	await f.finish(f.lastRequest(), "resolve");

	f.host.completed = 1;
	f.controller.settled();
	assert.deepEqual(f.delays(), []);
	f.host.completed = 3;
	f.controller.settled();
	f.tick(1_000);
	assert.equal(f.requests.length, 2);
});
