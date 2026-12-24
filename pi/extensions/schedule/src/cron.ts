import { Cron, CronDate } from "croner";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface CronPlan {
	jitterMs: number;
	jitterWindowMs: number;
	timezone: string;
	next: (after: number) => number | undefined;
}

export function calculateJitter(seed: string, windowMs: number): number {
	if (windowMs <= 0) return 0;
	let hash = 0xcbf29ce484222325n;
	for (const byte of new TextEncoder().encode(seed)) {
		hash ^= BigInt(byte);
		hash = BigInt.asUintN(64, hash * 0x100000001b3n);
	}
	const offsetNs = hash % (BigInt(windowMs) * 1_000_000n);
	return Number(offsetNs / 1_000_000n);
}

function intervalMilliseconds(duration: string): number {
	const units: Record<string, number> = {
		ns: 0.000001,
		us: 0.001,
		µs: 0.001,
		μs: 0.001,
		ms: 1,
		s: 1000,
		m: MINUTE,
		h: 60 * MINUTE,
	};
	const sign = duration.startsWith("-") ? -1 : 1;
	const value = duration.replace(/^[+-]/, "");
	if (value === "0") return 1000;
	const parts = [
		...value.matchAll(/(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/g),
	];
	if (!parts.length || parts.map((part) => part[0]).join("") !== value)
		throw new Error(
			"Invalid @every duration. Use units such as 30s, 5m or 1h30m.",
		);
	let milliseconds = 0;
	for (const part of parts) milliseconds += Number(part[1]) * units[part[2]!]!;
	if (!Number.isSafeInteger(Math.floor(milliseconds)))
		throw new Error("@every duration is too large.");
	// Go's ConstantDelaySchedule has whole-second precision and a one-second floor.
	return Math.max(1000, Math.floor((sign * milliseconds) / 1000) * 1000);
}

function wildcard(field: string): boolean {
	return field.split(",").some((part) => /^[*?](?:\/0*1)?$/.test(part));
}

function jitterWindow(
	next: CronPlan["next"],
	fields: string[],
	epoch: number,
): number {
	const first = next(epoch - 1000);
	if (first === undefined) return 0;
	if (fields.slice(2).every(wildcard) && first === epoch) {
		const second = next(first);
		const third = second === undefined ? undefined : next(second);
		if (second !== undefined && third !== undefined) {
			const interval = second - first;
			if (interval > 0 && interval < DAY && third - second === interval)
				return interval;
		}
	}
	return MINUTE;
}

export function createCronPlan(
	expression: string,
	seed: string,
	exactTiming: boolean,
): CronPlan {
	let pattern = expression;
	let timezone: string | undefined;
	const prefix = /^(?:CRON_TZ|TZ)=(\S+)\s+(.+)$/.exec(pattern);
	if (prefix) {
		timezone = prefix[1] === "Local" ? undefined : prefix[1];
		pattern = prefix[2]!;
	}
	if (timezone) {
		try {
			new Intl.DateTimeFormat("en-US", { timeZone: timezone });
		} catch {
			throw new Error(
				"Invalid cron timezone. Use an IANA name such as Europe/London.",
			);
		}
	}
	const zone = timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
	if (pattern.startsWith("@every ")) {
		const interval = intervalMilliseconds(pattern.slice(7).trim());
		return {
			jitterMs: 0,
			jitterWindowMs: 0,
			timezone: zone,
			next: (after) => Math.floor(after / 1000) * 1000 + interval,
		};
	}
	try {
		if (
			pattern.startsWith("@") &&
			!/^@(yearly|annually|monthly|weekly|daily|midnight|hourly)$/.test(pattern)
		)
			throw new Error("Unsupported cron alias.");
		// No callback or name: Croner only calculates dates; it owns no timer or job.
		const cron = new Cron(pattern, {
			mode: "5-part",
			paused: true,
			sloppyRanges: true,
			...(timezone ? { timezone } : {}),
		});
		const fields = cron.getPattern()!.trim().split(/\s+/);
		const weekdayBounds = fields[4]!
			.split(",")
			.flatMap((part) => part.split("/")[0]!.split("-"));
		if (weekdayBounds.some((bound) => Number(bound) === 7))
			throw new Error("Weekday 7 is not supported by the reference parser.");
		const numeric = fields.map((field, index) => {
			if (index === 3)
				return field.replace(
					/JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC/gi,
					"1",
				);
			if (index === 4)
				return field.replace(/SUN|MON|TUE|WED|THU|FRI|SAT/gi, "1");
			return field;
		});
		if (
			numeric.some((field) =>
				field
					.split(",")
					.some((part) => !/^(?:\d+(?:-\d+)?|[*?])(?:\/\d+)?$/.test(part)),
			)
		)
			throw new Error("Only standard cron fields are supported.");
		// Preserve Go's wildcard day semantics for expressions such as */1 and *,1.
		const normalized = fields.map((field) => (wildcard(field) ? "*" : field));
		const calendar =
			normalized.join(" ") === fields.join(" ")
				? cron
				: new Cron(normalized.join(" "), {
						mode: "5-part",
						paused: true,
						sloppyRanges: true,
						...(timezone ? { timezone } : {}),
					});
		const next: CronPlan["next"] = (after) =>
			calendar.nextRun(new Date(after))?.getTime();
		// The recovered window calculation evaluates default/local cron in UTC.
		const referenceZone = timezone ?? "UTC";
		const reference = new Cron(normalized.join(" "), {
			mode: "5-part",
			paused: true,
			sloppyRanges: true,
			timezone: referenceZone,
		});
		const referenceNext: CronPlan["next"] = (after) =>
			reference.nextRun(new Date(after))?.getTime();
		const epoch = new CronDate("1970-01-01T00:00:00", referenceZone)
			.getDate()
			.getTime();
		const window = exactTiming ? 0 : jitterWindow(referenceNext, fields, epoch);
		return {
			jitterMs: calculateJitter(seed, window),
			jitterWindowMs: window,
			timezone: zone,
			next,
		};
	} catch {
		throw new Error(
			"Invalid CronExpression. Use five fields with weekday 0-6 (Sunday=0), a calendar alias such as @daily, or @every with a duration (for example @every 5m). Optional timezone prefix: CRON_TZ=Europe/London.",
		);
	}
}
