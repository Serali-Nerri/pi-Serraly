import {
	defineTool,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { CodeModeExtensionToolRegistration } from "@thelya/pi-codex-conversion/code-mode";
import {
	checkParameters,
	createRequest,
	scheduleParameters,
} from "./src/parameters.js";
import {
	isActive,
	TaskScheduler,
	taskLine,
	taskView,
	type ScheduledTask,
} from "./src/scheduler.js";
import { showTaskPanel } from "./src/tasks-ui.js";

const SCOPE =
	"Runs only while this Pi session stays open; no persistence or background daemon.";
const CRON_SCOPE =
	"Pi has no current-task completion event: this cron is not automatically cancelled when the agent finishes a reply. Cancel it explicitly when its work is done.";
const HELP = `Actions: create, list (optional TaskId for full details), cancel (TaskId or all), clear (finished entries only). Create with Prompt and exactly one of DurationSeconds or CronExpression. TimerCondition: never (default) or any incoming user/custom message; sender IDs are unavailable. Cron: five fields or @every duration, optional MaxIterations (0 means unlimited), ExactTiming (default false; set true only for an explicit exact-time request). IsDaemon=true is unsupported. ${SCOPE} ${CRON_SCOPE} List output includes prompt previews; use TaskId for the full prompt.`;

function notification(task: ScheduledTask): string {
	if (task.kind === "timer")
		return `Timer #${task.id} fired.\n${task.prompt || `Timer expired after ${task.durationSeconds} seconds.`}`;
	const prompt = task.prompt
		? `${task.prompt} (iteration ${task.iterations})`
		: `Cron schedule triggered (iteration ${task.iterations}).`;
	return `Schedule #${task.id}: ${prompt}`;
}

export default async function scheduleExtension(pi: ExtensionAPI) {
	let context: ExtensionContext | undefined;
	let codeModeRegistration: CodeModeExtensionToolRegistration | undefined;
	const listeners = new Set<() => void>();
	const reportedFailures = new Set<string>();
	const scheduler = new TaskScheduler(
		(task) => {
			pi.sendMessage(
				{
					customType: "pi-schedule-fired",
					content: notification(task),
					display: true,
					details: taskView(task, true),
				},
				{ triggerTurn: true, deliverAs: "steer" },
			);
			if (task.kind === "cron" && task.status === "completed")
				pi.sendMessage(
					{
						customType: "pi-schedule-completed",
						content: `Schedule #${task.id} completed after ${task.iterations} iterations. ${task.reason ?? ""}`,
						display: true,
						details: { TaskId: task.id, iterations: task.iterations },
					},
					{ triggerTurn: true, deliverAs: "steer" },
				);
		},
		() => {
			for (const id of reportedFailures)
				if (!scheduler.tasks.has(id)) reportedFailures.delete(id);
			if (context?.hasUI) {
				const active = [...scheduler.tasks.values()].filter(isActive).length;
				context.ui.setStatus(
					"pi-schedule",
					active ? `${active} scheduled` : undefined,
				);
				for (const task of scheduler.tasks.values())
					if (task.status === "failed" && !reportedFailures.has(task.id)) {
						reportedFailures.add(task.id);
						context.ui.notify(
							`Schedule #${task.id} stopped. ${task.reason ?? ""}`,
							"error",
						);
					}
			}
			for (const listener of listeners) listener();
		},
	);
	const subscribe = (listener: () => void) => {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};
	const display = (text: string) => {
		pi.sendMessage(
			{ customType: "pi-schedule-tasks", content: text, display: true },
			{ triggerTurn: false },
		);
	};
	const details = (id: string): ScheduledTask => {
		const task = scheduler.tasks.get(id);
		if (!task)
			throw new Error(`Task #${id} was not found. List tasks for current IDs.`);
		return task;
	};
	const listText = () =>
		scheduler.tasks.size
			? [...scheduler.tasks.values()].map(taskLine).join("\n")
			: "No schedule entries in this session.";

	pi.on("session_start", (_event, ctx) => {
		context = ctx;
		scheduler.stop();
		reportedFailures.clear();
	});
	pi.on("session_shutdown", () => {
		scheduler.stop();
		context = undefined;
		listeners.clear();
		reportedFailures.clear();
		codeModeRegistration?.unregister();
	});
	pi.on("session_tree", (_event, ctx) => {
		context = ctx;
		const active = [...scheduler.tasks.values()].filter(isActive).length;
		scheduler.stop();
		if (active && ctx.hasUI)
			ctx.ui.notify(
				`${active} schedule(s) cleared after changing the conversation branch.`,
				"info",
			);
	});
	pi.on("input", (_event, ctx) => {
		context = ctx;
		// Input runs on receipt, before a busy session dequeues a follow-up message.
		scheduler.cancelOnMessage();
		return { action: "continue" };
	});
	pi.on("message_start", (event, ctx) => {
		context = ctx;
		if (
			event.message.role === "user" ||
			(event.message.role === "custom" &&
				event.message.customType !== "pi-schedule-tasks")
		)
			scheduler.cancelOnMessage();
	});

	const tool = defineTool({
		name: "schedule",
		label: "Schedule",
		description:
			"Create or manage timers and cron notifications in the current Pi session. Call without arguments for help.",
		parameters: scheduleParameters,
		async execute(_id, args, signal, _update, ctx) {
			if (!checkParameters(args))
				throw new Error(
					"Invalid schedule arguments. Call schedule with no arguments for help.",
				);
			if (signal?.aborted) throw new Error("Schedule request cancelled.");
			context = ctx;
			const result = (
				text: string,
				tasks: ScheduledTask[] = [],
				full = false,
			) => ({
				content: [{ type: "text" as const, text }],
				details: {
					action: args.action ?? "help",
					tasks: tasks.map((task) => taskView(task, full)),
				},
			});
			switch (args.action) {
				case undefined:
				case "help":
					return result(HELP);
				case "create": {
					const task = scheduler.create(
						createRequest(args),
						ctx.sessionManager.getSessionId(),
					);
					return result(
						`${taskLine(task)}.\n${SCOPE}${task.kind === "cron" ? `\n${CRON_SCOPE}` : ""}`,
						[task],
						true,
					);
				}
				case "list": {
					if (args.TaskId) {
						const task = details(args.TaskId);
						return result(
							JSON.stringify(taskView(task, true), null, 2),
							[task],
							true,
						);
					}
					return result(listText(), [...scheduler.tasks.values()]);
				}
				case "cancel": {
					const count = scheduler.cancel(args.TaskId);
					return result(
						`Cancelled ${count} active schedule(s). Notifications already delivered to Pi cannot be retracted.`,
					);
				}
				case "clear":
					return result(
						`Cleared ${scheduler.clearFinished()} finished entries. Active schedules are unchanged.`,
					);
			}
			throw new Error(
				"Unknown schedule action. Call schedule with no arguments for help.",
			);
		},
	});
	pi.registerTool(tool);

	pi.registerCommand("schedule", {
		description: "Ask the agent to schedule a deferred instruction",
		handler: async (args, ctx) => {
			if (!args.trim()) {
				display(
					"Usage: /schedule <when and what to do>\nExample: /schedule in 10 minutes, check whether staging finished deploying\n" +
						SCOPE,
				);
				return;
			}
			context = ctx;
			pi.sendUserMessage(
				`Create the requested timer or cron using the schedule tool. Interpret when to fire and what Prompt to deliver; ask only if needed. Report unsupported requirements without silently changing them.\n\n${args}`,
				{ deliverAs: "followUp" },
			);
		},
	});
	pi.registerCommand("tasks", {
		description: "View, cancel or clear this session's schedule entries",
		getArgumentCompletions(prefix) {
			const values = [
				"list",
				"clear",
				"cancel all",
				...[...scheduler.tasks.keys()].map((id) => `cancel ${id}`),
			];
			const matches = values.filter((value) => value.startsWith(prefix));
			return matches.length
				? matches.map((value) => ({ value, label: value }))
				: null;
		},
		handler: async (args, ctx) => {
			context = ctx;
			const [action, id, extra] = args.trim().split(/\s+/);
			if (!action && ctx.mode === "tui") {
				const selected = await showTaskPanel(ctx, scheduler, subscribe);
				if (selected && scheduler.tasks.has(selected))
					display(JSON.stringify(taskView(details(selected), true), null, 2));
				return;
			}
			if ((!action || action === "list") && !extra) {
				display(
					id
						? JSON.stringify(taskView(details(id), true), null, 2)
						: listText(),
				);
			} else if (action === "cancel" && id && !extra) {
				display(`Cancelled ${scheduler.cancel(id)} active schedule(s).`);
			} else if (action === "clear" && !id) {
				display(
					`Cleared ${scheduler.clearFinished()} finished entries. Active schedules are unchanged.`,
				);
			} else {
				display(
					"Usage: /tasks [list [ID] | cancel ID | cancel all | clear]. Only schedules from this extension are shown.",
				);
			}
		},
	});

	try {
		const { adaptToolForCodeMode, registerCodeModeExtensionTools } =
			await import("@thelya/pi-codex-conversion/code-mode");
		codeModeRegistration = registerCodeModeExtensionTools(pi, () => [
			adaptToolForCodeMode(tool, { discovery: "empty", deferLoading: true }),
		]);
	} catch (error) {
		if (
			!(error instanceof Error) ||
			!("code" in error) ||
			(error.code !== "ERR_MODULE_NOT_FOUND" &&
				error.code !== "MODULE_NOT_FOUND") ||
			!/Cannot find (?:package|module) ['"]@thelya\/pi-codex-conversion(?:\/code-mode)?['"]/.test(
				error.message,
			)
		)
			throw error;
	}
}
