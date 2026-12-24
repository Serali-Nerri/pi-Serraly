import { createCronPlan, type CronPlan } from "./cron.js";
import type { CronRequest, TimerRequest } from "./parameters.js";

const MAX_TIMEOUT = 2_147_483_647;
export const MAX_TASKS = 100;

interface TaskState {
	id: string;
	status: "pending" | "active" | "fired" | "completed" | "cancelled" | "failed";
	createdAt: number;
	iterations: number;
	nextFireAt: number | undefined;
	lastFiredAt: number | undefined;
	reason: string | undefined;
	timer?: ReturnType<typeof setTimeout>;
}

export type ScheduledTask = TaskState &
	(TimerRequest | (CronRequest & { plan: CronPlan; nextSlot: number }));

export function isActive(task: ScheduledTask): boolean {
	return task.status === "pending" || task.status === "active";
}

export class TaskScheduler {
	readonly tasks = new Map<string, ScheduledTask>();
	private nextId = 1;
	private readonly deliver: (task: ScheduledTask) => void;
	private readonly changed: () => void;

	constructor(deliver: (task: ScheduledTask) => void, changed: () => void) {
		this.deliver = deliver;
		this.changed = changed;
	}

	create(
		request: TimerRequest | CronRequest,
		sessionId: string,
	): ScheduledTask {
		if (this.tasks.size >= MAX_TASKS)
			throw new Error(
				`At most ${MAX_TASKS} task entries can be kept. Clear finished entries before creating another schedule.`,
			);
		if (
			request.kind === "timer" &&
			request.condition === "any" &&
			[...this.tasks.values()].some(
				(task) =>
					task.kind === "timer" && task.condition === "any" && isActive(task),
			)
		)
			throw new Error(
				"A timer already waits for any incoming message. Cancel it before creating another overlapping TimerCondition=any timer.",
			);
		const id = String(this.nextId++);
		const now = Date.now();
		const state: TaskState = {
			id,
			status: request.kind === "timer" ? "pending" : "active",
			createdAt: now,
			iterations: 0,
			nextFireAt: undefined,
			lastFiredAt: undefined,
			reason: undefined,
		};
		let task: ScheduledTask;
		if (request.kind === "timer") {
			task = {
				...state,
				...request,
				nextFireAt: now + request.durationSeconds * 1000,
			};
		} else {
			// Pi has no Antigravity cascade/step IDs; session ID and local task ID substitute.
			const seed = `${sessionId}_${id}_${request.expression}_${request.prompt}`;
			const plan = createCronPlan(
				request.expression,
				seed,
				request.exactTiming,
			);
			const nextSlot = plan.next(now - plan.jitterMs);
			if (nextSlot === undefined)
				throw new Error("CronExpression has no future occurrence.");
			task = {
				...state,
				...request,
				plan,
				nextSlot,
				nextFireAt:
					nextSlot + plan.jitterMs > now
						? nextSlot + plan.jitterMs
						: now + 1000,
			};
		}
		if (
			task.nextFireAt === undefined ||
			Number.isNaN(new Date(task.nextFireAt).getTime())
		)
			throw new Error(
				"The requested schedule is outside the supported date range.",
			);
		this.tasks.set(id, task);
		this.arm(task);
		this.changed();
		return task;
	}

	cancel(id: string, reason = "Cancelled by request."): number {
		if (id !== "all" && !this.tasks.has(id))
			throw new Error(`Task #${id} was not found. List tasks for current IDs.`);
		let count = 0;
		for (const task of this.tasks.values()) {
			if ((id === "all" || task.id === id) && isActive(task)) {
				clearTimeout(task.timer);
				delete task.timer;
				task.status = "cancelled";
				task.reason = reason;
				task.nextFireAt = undefined;
				count++;
			}
		}
		if (count) this.changed();
		return count;
	}

	cancelOnMessage(): void {
		for (const task of this.tasks.values())
			if (task.kind === "timer" && task.condition === "any" && isActive(task))
				this.cancel(task.id, "Cancelled early by an incoming message.");
	}

	clearFinished(): number {
		let count = 0;
		for (const [id, task] of this.tasks)
			if (!isActive(task)) {
				this.tasks.delete(id);
				count++;
			}
		if (count) this.changed();
		return count;
	}

	stop(): void {
		for (const task of this.tasks.values()) clearTimeout(task.timer);
		this.tasks.clear();
		this.changed();
	}

	private arm(task: ScheduledTask): void {
		if (task.nextFireAt === undefined || !isActive(task)) return;
		const deadline = task.nextFireAt;
		const remaining = deadline - Date.now();
		task.timer = setTimeout(
			() => {
				if (this.tasks.get(task.id) !== task || !isActive(task)) return;
				delete task.timer;
				if (Date.now() < deadline) {
					this.arm(task);
					return;
				}
				this.fire(task);
			},
			Math.max(1, Math.min(MAX_TIMEOUT, remaining)),
		);
		task.timer.unref();
	}

	private fire(task: ScheduledTask): void {
		const now = Date.now();
		task.iterations++;
		task.lastFiredAt = now;
		task.nextFireAt = undefined;
		try {
			if (task.kind === "timer") {
				task.status = "fired";
			} else if (
				task.maxIterations !== undefined &&
				task.iterations >= task.maxIterations
			) {
				task.status = "completed";
				task.reason = `Reached the maximum of ${task.maxIterations} iterations.`;
			} else {
				const next = task.plan.next(
					Math.max(now - task.plan.jitterMs, task.nextSlot),
				);
				if (next === undefined) {
					task.status = "completed";
					task.reason = "No future cron occurrence.";
				} else {
					task.nextSlot = next;
					const deadline = next + task.plan.jitterMs;
					task.nextFireAt = deadline > now ? deadline : now + 1000;
				}
			}
			this.deliver(task);
			this.arm(task);
		} catch {
			clearTimeout(task.timer);
			delete task.timer;
			task.status = "failed";
			task.nextFireAt = undefined;
			task.reason =
				"Notification or scheduling failed. Create a new schedule to retry.";
		}
		this.changed();
	}
}

export function taskView(task: ScheduledTask, full = false) {
	return {
		TaskId: task.id,
		kind: task.kind,
		status: task.status,
		Prompt: full ? task.prompt : task.prompt.replace(/\s+/g, " ").slice(0, 120),
		createdAt: new Date(task.createdAt).toISOString(),
		iterations: task.iterations,
		nextFireAt:
			task.nextFireAt === undefined
				? undefined
				: new Date(task.nextFireAt).toISOString(),
		lastFiredAt:
			task.lastFiredAt === undefined
				? undefined
				: new Date(task.lastFiredAt).toISOString(),
		reason: task.reason,
		...(task.kind === "timer"
			? {
					DurationSeconds: task.durationSeconds,
					TimerCondition: task.condition,
				}
			: {
					CronExpression: task.expression,
					MaxIterations: task.maxIterations ?? 0,
					ExactTiming: task.exactTiming,
					jitterMs: task.plan.jitterMs,
					jitterWindowMs: task.plan.jitterWindowMs,
					timezone: task.plan.timezone,
				}),
	};
}

export function taskLine(task: ScheduledTask): string {
	const schedule =
		task.kind === "timer"
			? `${task.durationSeconds}s`
			: task.expression.slice(0, 80);
	const prompt = task.prompt.replace(/\s+/g, " ").slice(0, 80);
	const next =
		task.nextFireAt === undefined
			? ""
			: `; next ${new Date(task.nextFireAt).toISOString()}`;
	return `#${task.id} ${task.kind} ${task.status}; ${schedule}; ${task.iterations} fired${next}; ${prompt || "(default notification)"}`;
}
