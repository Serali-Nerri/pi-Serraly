import {
	bool,
	compile,
	int,
	lit,
	obj,
	oneOf,
	opt,
	str,
	union,
	type Static,
} from "@earendil-works/pi-schema";

const creationProperties = {
	Prompt: str({
		maxLength: 4096,
		description:
			"Required for create. Instruction to deliver; empty uses a default notification.",
	}),
	DurationSeconds: opt(int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
	TimerCondition: opt(
		str({
			description:
				"Timer only: never (default) or any. Sender IDs are unavailable in Pi.",
		}),
	),
	CronExpression: opt(
		str({
			maxLength: 256,
			description: "Five-field cron expression, or @every duration.",
		}),
	),
	MaxIterations: opt(int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
	IsDaemon: opt(bool({ description: "Cron only. true is unavailable in Pi." })),
	ExactTiming: opt(
		bool({
			description:
				"Cron only. true disables jitter; use only for explicit exact-time requests.",
		}),
	),
};

const createParameters = obj({ action: lit("create"), ...creationProperties });

// Providers need an object with root properties; Anthropic drops root unions.
export const scheduleParameters = obj({
	action: opt({
		...oneOf(["help", "create", "list", "cancel", "clear"]),
		type: "string",
	}),
	...creationProperties,
	Prompt: opt(creationProperties.Prompt),
	TaskId: opt(
		str({
			minLength: 1,
			description:
				"For list or cancel. Use all to cancel every active schedule.",
		}),
	),
});

const actionParameters = union([
	obj({ action: opt(lit("help")) }),
	createParameters,
	obj({ action: lit("list"), TaskId: opt(str({ minLength: 1 })) }),
	obj({ action: lit("cancel"), TaskId: str({ minLength: 1 }) }),
	obj({ action: lit("clear") }),
]);

export const checkParameters = compile(actionParameters).check;
export type ScheduleParameters = Static<typeof actionParameters>;

export type TimerRequest = {
	kind: "timer";
	prompt: string;
	durationSeconds: number;
	condition: "never" | "any";
};

export type CronRequest = {
	kind: "cron";
	prompt: string;
	expression: string;
	maxIterations: number | undefined;
	exactTiming: boolean;
};

export function createRequest(
	args: Static<typeof createParameters>,
): TimerRequest | CronRequest {
	const duration = args.DurationSeconds ?? 0;
	const expression = args.CronExpression?.trim() ?? "";
	const hasTimer = duration > 0;
	const hasCron = expression.length > 0;
	if (hasTimer === hasCron)
		throw new Error(
			"Provide exactly one of DurationSeconds or CronExpression.",
		);
	if (duration > 0) {
		if ((args.MaxIterations ?? 0) > 0 || args.IsDaemon || args.ExactTiming)
			throw new Error(
				"MaxIterations, IsDaemon and ExactTiming are cron-only parameters.",
			);
		const condition = args.TimerCondition || "never";
		if (condition !== "never" && condition !== "any")
			throw new Error(
				"Pi does not expose message sender IDs. TimerCondition supports never or any, not a specific sender.",
			);
		return {
			kind: "timer",
			prompt: args.Prompt,
			durationSeconds: duration,
			condition,
		};
	}
	if (args.TimerCondition)
		throw new Error("TimerCondition is only available with DurationSeconds.");
	if (args.IsDaemon)
		throw new Error(
			"IsDaemon is unavailable: Pi does not expose current-task completion. Omit IsDaemon or use false for a session-scoped schedule that requires explicit cancellation.",
		);
	return {
		kind: "cron",
		prompt: args.Prompt,
		expression,
		maxIterations: args.MaxIterations || undefined,
		exactTiming: args.ExactTiming ?? false,
	};
}
