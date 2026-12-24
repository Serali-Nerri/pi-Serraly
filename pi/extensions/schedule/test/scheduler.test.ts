import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
	createEventBus,
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionEvent,
	type ExtensionToolContext,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import scheduleExtension from "../index.js";
import type {
	CronRequest,
	scheduleParameters,
	TimerRequest,
} from "../src/parameters.js";
import {
	TaskScheduler,
	taskView,
	type ScheduledTask,
} from "../src/scheduler.js";

function timer(
	durationSeconds: number,
	condition: TimerRequest["condition"] = "never",
): TimerRequest {
	return { kind: "timer", prompt: "", durationSeconds, condition };
}

function cron(seconds: number, maxIterations: number): CronRequest {
	return {
		kind: "cron",
		prompt: "",
		expression: `@every ${seconds}s`,
		exactTiming: true,
		maxIterations,
	};
}

function schedulerFixture(
	t: TestContext,
	deliver?: (task: ScheduledTask) => void,
) {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
	const delivered: string[] = [];
	const scheduler = new TaskScheduler(
		(task) => {
			delivered.push(task.id);
			deliver?.(task);
		},
		() => {},
	);
	return { scheduler, delivered };
}

for (const first of ["message", "tick"] as const) {
	test(`simultaneous timers settle in event order when ${first} wins`, (t) => {
		const { scheduler, delivered } = schedulerFixture(t);
		const incoming = scheduler.create(timer(5, "any"), "session");
		const unconditional = scheduler.create(timer(5), "session");

		if (first === "message") {
			// The deadline has arrived, but the timer callback has not run.
			t.mock.timers.setTime(5_000);
			scheduler.cancelOnMessage();
			t.mock.timers.tick(0);
			assert.equal(incoming.status, "cancelled");
			assert.deepEqual(delivered, [unconditional.id]);
		} else {
			t.mock.timers.tick(5_000);
			assert.equal(incoming.status, "fired");
			scheduler.cancelOnMessage();
			assert.equal(incoming.status, "fired");
			assert.deepEqual(delivered, [incoming.id, unconditional.id]);
		}
		assert.equal(unconditional.status, "fired");
		const settled = [...delivered];
		t.mock.timers.tick(5_000);
		assert.deepEqual(delivered, settled);
	});
}

test("admission failures leave task views and the next ID unchanged", (t) => {
	const { scheduler } = schedulerFixture(t);
	const first = scheduler.create(timer(5, "any"), "session");
	const views = () =>
		[...scheduler.tasks.values()].map((task) => taskView(task, true));
	const beforeOverlap = views();
	assert.throws(
		() => scheduler.create(timer(10, "any"), "session"),
		/already waits/,
	);
	assert.deepEqual(views(), beforeOverlap);

	for (let id = 2; id <= 100; id++) scheduler.create(timer(10), "session");
	const atCapacity = views();
	assert.equal(atCapacity.length, 100);
	assert.throws(() => scheduler.create(timer(10), "session"), /At most 100/);
	assert.deepEqual(views(), atCapacity);

	assert.equal(scheduler.cancel(first.id), 1);
	assert.equal(scheduler.cancel(first.id), 0);
	const active = views().filter((view) => view.TaskId !== first.id);
	assert.equal(scheduler.clearFinished(), 1);
	assert.deepEqual(views(), active);
	assert.equal(scheduler.create(timer(10), "session").id, "101");
});

test("a long timer wakes at the timeout cap and delivers only at its absolute deadline", (t) => {
	const { scheduler, delivered } = schedulerFixture(t);
	const arm = t.mock.method(globalThis, "setTimeout");
	const cap = 2_147_483_647;
	const durationSeconds = 30 * 24 * 60 * 60;
	const deadline = durationSeconds * 1_000;
	const task = scheduler.create(timer(durationSeconds), "session");
	assert.equal(task.nextFireAt, deadline);
	assert.deepEqual(
		arm.mock.calls.map((call) => call.arguments[1]),
		[cap],
	);

	t.mock.timers.tick(cap - 1);
	assert.equal(arm.mock.callCount(), 1);
	t.mock.timers.tick(1);
	assert.deepEqual(
		arm.mock.calls.map((call) => call.arguments[1]),
		[cap, deadline - cap],
	);
	assert.equal(task.nextFireAt, deadline);
	assert.deepEqual(delivered, []);
	t.mock.timers.tick(deadline - cap - 1);
	assert.deepEqual(delivered, []);
	t.mock.timers.tick(1);
	assert.equal(task.status, "fired");
	assert.equal(task.lastFiredAt, deadline);
	t.mock.timers.tick(cap);
	assert.deepEqual(delivered, [task.id]);
	assert.equal(arm.mock.callCount(), 2);
});

test("@every skips missed slots and stops at the iteration limit", (t) => {
	const { scheduler, delivered } = schedulerFixture(t);
	const arm = t.mock.method(globalThis, "setTimeout");
	const task = scheduler.create(cron(1, 2), "session");

	t.mock.timers.setTime(5_000);
	t.mock.timers.tick(0);
	assert.deepEqual(delivered, [task.id]);
	assert.equal(task.iterations, 1);
	assert.equal(task.nextFireAt, 6_000);
	t.mock.timers.tick(999);
	assert.deepEqual(delivered, [task.id]);
	t.mock.timers.tick(1);
	assert.equal(task.status, "completed");
	assert.equal(task.iterations, 2);
	assert.equal(task.nextFireAt, undefined);
	t.mock.timers.tick(10_000);
	assert.deepEqual(delivered, [task.id, task.id]);
	assert.equal(arm.mock.callCount(), 2);
});

test("a thrown delivery terminates only the failing task", (t) => {
	const { scheduler, delivered } = schedulerFixture(t, (task) => {
		if (task.prompt === "fail") throw new Error("delivery failed");
	});
	const failing = scheduler.create(
		{ ...cron(1, 3), prompt: "fail" },
		"session",
	);
	const sibling = scheduler.create(cron(1, 3), "session");

	t.mock.timers.tick(1_000);
	assert.deepEqual(delivered, [failing.id, sibling.id]);
	assert.equal(failing.status, "failed");
	assert.equal(failing.iterations, 1);
	assert.equal(failing.nextFireAt, undefined);
	assert.equal(scheduler.cancel(failing.id), 0);
	assert.equal(scheduler.clearFinished(), 1);
	assert.equal(scheduler.tasks.has(failing.id), false);
	assert.equal(scheduler.tasks.get(sibling.id), sibling);

	t.mock.timers.tick(1_000);
	t.mock.timers.tick(1_000);
	assert.equal(sibling.status, "completed");
	assert.deepEqual(delivered, [failing.id, sibling.id, sibling.id, sibling.id]);
});

async function adapterFixture(t: TestContext) {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
	const handlers = new Map<
		string,
		(event: ExtensionEvent, ctx: ExtensionContext) => unknown
	>();
	const messages: Parameters<ExtensionAPI["sendMessage"]>[0][] = [];
	let tool: ToolDefinition<typeof scheduleParameters> | undefined;
	const context = {
		hasUI: false,
		sessionManager: { getSessionId: () => "session" },
	} as ExtensionToolContext;
	await scheduleExtension({
		events: createEventBus(),
		on(
			name: string,
			handler: (event: ExtensionEvent, ctx: ExtensionContext) => unknown,
		) {
			handlers.set(name, handler);
		},
		registerTool(definition: ToolDefinition<typeof scheduleParameters>) {
			tool = definition;
		},
		registerCommand() {},
		sendMessage(message: (typeof messages)[number]) {
			messages.push(message);
		},
	} as unknown as ExtensionAPI);
	return {
		messages,
		emit(event: ExtensionEvent) {
			const handler = handlers.get(event.type);
			assert.ok(handler, `Missing ${event.type} handler`);
			return handler(event, context);
		},
		async create(condition: TimerRequest["condition"], prompt: string) {
			assert.ok(tool);
			await tool.execute(
				"call",
				{
					action: "create",
					Prompt: prompt,
					DurationSeconds: 5,
					TimerCondition: condition,
				},
				undefined,
				undefined,
				context,
			);
		},
	};
}

for (const event of [
	{ type: "session_tree", newLeafId: "new", oldLeafId: "old" },
	{ type: "session_shutdown", reason: "quit" },
] as const) {
	test(`the adapter stops pending timers on ${event.type}`, async (t) => {
		const f = await adapterFixture(t);
		await f.create("any", "first task");
		await f.create("never", "second task");
		f.emit(event);
		t.mock.timers.tick(10_000);
		assert.deepEqual(f.messages, []);
	});
}

test("the adapter ignores inspection messages but cancels message-sensitive timers on input", async (t) => {
	const f = await adapterFixture(t);
	await f.create("any", "survives inspection");
	f.emit({
		type: "message_start",
		message: {
			role: "custom",
			customType: "pi-schedule-tasks",
			content: "Active schedules",
			display: true,
			timestamp: Date.now(),
		},
	});
	t.mock.timers.tick(5_000);
	assert.deepEqual(
		f.messages.map((message) => [message.customType, message.content]),
		[["pi-schedule-fired", "Timer #1 fired.\nsurvives inspection"]],
	);

	await f.create("any", "cancelled by input");
	await f.create("never", "survives input");
	assert.deepEqual(
		f.emit({ type: "input", text: "Hello", source: "interactive" }),
		{
			action: "continue",
		},
	);
	t.mock.timers.tick(5_000);
	assert.deepEqual(
		f.messages.map((message) => message.content),
		["Timer #1 fired.\nsurvives inspection", "Timer #3 fired.\nsurvives input"],
	);
});

test("scheduler invariants hold across seeded state transitions", (t) => {
	const seed = 0x51ced123;
	let state = seed;
	const random = (limit: number) => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return (state >>> 0) % limit;
	};
	const isActiveByStatus = (task: ScheduledTask) =>
		task.kind === "timer"
			? task.status === "pending"
			: task.status === "active";
	const deliveries = new Map<string, number>();
	const { scheduler } = schedulerFixture(t, ({ id }) => {
		deliveries.set(id, (deliveries.get(id) ?? 0) + 1);
	});
	const issued = new Map<string, ScheduledTask>();
	const retired = new Map<
		string,
		{ status: ScheduledTask["status"]; iterations: number }
	>();
	let highestId = 0;
	const commands = [
		"createTimer",
		"createTimer",
		"createCron",
		"createCron",
		"cancel",
		"cancelAll",
		"cancelOnMessage",
		"clearFinished",
		"stop",
		"advanceClock",
		"advanceClock",
	] as const;
	const trace: string[] = [];
	for (let step = 0; step < 400; step++) {
		try {
			const command = commands[random(commands.length)];
			switch (command) {
				case "createTimer":
				case "createCron": {
					const request =
						command === "createTimer"
							? timer(1 + random(10), random(2) ? "any" : "never")
							: cron(1 + random(4), 1 + random(4));
					trace.push(`${command} ${JSON.stringify(request)}`);
					const tasks = [...scheduler.tasks.values()];
					if (tasks.length >= 100) {
						assert.throws(
							() => scheduler.create(request, "session"),
							/At most 100/,
						);
					} else if (
						request.kind === "timer" &&
						request.condition === "any" &&
						tasks.some(
							(task) =>
								task.kind === "timer" &&
								task.condition === "any" &&
								isActiveByStatus(task),
						)
					) {
						assert.throws(
							() => scheduler.create(request, "session"),
							/already waits/,
						);
					} else {
						const task = scheduler.create(request, "session");
						const id = Number(task.id);
						assert.ok(Number.isSafeInteger(id) && id > highestId);
						highestId = id;
						issued.set(task.id, task);
					}
					break;
				}
				case "cancel": {
					const ids = [...scheduler.tasks.keys()];
					const id = ids[random(Math.max(1, ids.length))] ?? "0";
					trace.push(`cancel ${id}`);
					if (id === "0")
						assert.throws(() => scheduler.cancel(id), /not found/);
					else scheduler.cancel(id);
					break;
				}
				case "cancelAll":
					trace.push(command);
					scheduler.cancel("all");
					break;
				case "cancelOnMessage":
					trace.push(command);
					scheduler.cancelOnMessage();
					break;
				case "clearFinished":
					trace.push(command);
					scheduler.clearFinished();
					break;
				case "stop":
					trace.push(command);
					scheduler.stop();
					break;
				case "advanceClock": {
					const ms = random(15_001);
					trace.push(`advanceClock ${ms}`);
					t.mock.timers.tick(ms);
					break;
				}
			}
			assert.ok(scheduler.tasks.size <= 100);
			assert.ok(
				[...scheduler.tasks.values()].filter(
					(task) =>
						task.kind === "timer" &&
						task.condition === "any" &&
						isActiveByStatus(task),
				).length <= 1,
			);
			for (const id of deliveries.keys()) assert.ok(issued.has(id));
			for (const [id, task] of issued) {
				const current = { status: task.status, iterations: task.iterations };
				assert.equal(deliveries.get(id) ?? 0, current.iterations);
				const previous = retired.get(id);
				if (previous) assert.deepEqual(current, previous);
				else if (!isActiveByStatus(task) || !scheduler.tasks.has(id))
					retired.set(id, current);
			}
		} catch (error) {
			t.diagnostic(JSON.stringify({ seed, step, trace }));
			throw error;
		}
	}
});
