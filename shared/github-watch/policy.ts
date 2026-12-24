import { feedbackMessage, runResult } from "./notifications.ts";
import type {
	FailureKind,
	PendingEvent,
	PollResult,
	ThreadSnapshot,
	WatchBaseline,
	WatchEntry,
	WatchFailure,
	WatchPhase,
	WatchTarget,
} from "./model.ts";

const MINUTE = 60_000;
const pauseAfter: Record<FailureKind, number> = {
	transient: 5,
	rate_limit: 5,
	cli: 1,
	auth: 1,
	access: 1,
	parse: 2,
	delivery: 4,
};

export function computeRetryDelayMs(
	failure: WatchFailure,
	attempt: number,
	jitter: number,
): number {
	if (failure.kind === "delivery") return 15_000 * 2 ** (attempt - 1);
	const backoff = Math.min(
		5 * MINUTE,
		Math.round(MINUTE * 2 ** (attempt - 1) * (1 + jitter * 0.1)),
	);
	return Math.max(backoff, Math.min(10 * MINUTE, failure.retryAfterMs ?? 0));
}

export function applyPollFailure(
	entry: WatchEntry,
	failure: WatchFailure,
	jitter: number,
): WatchEntry {
	const { phase } = entry;
	const sameBudget =
		phase.status === "retrying" &&
		(phase.lastFailure.kind === failure.kind ||
			(["transient", "rate_limit"].includes(phase.lastFailure.kind) &&
				["transient", "rate_limit"].includes(failure.kind)));
	const attempt = sameBudget ? phase.attempt + 1 : 1;
	if (attempt >= pauseAfter[failure.kind])
		return {
			...entry,
			phase: { status: "paused", failure, pausedAt: failure.at },
		};
	return {
		...entry,
		phase: {
			status: "retrying",
			attempt,
			lastFailure: failure,
			nextCheckAt: failure.at + computeRetryDelayMs(failure, attempt, jitter),
		},
	};
}

export function diffThreadSnapshot(
	before: ThreadSnapshot,
	after: ThreadSnapshot,
) {
	let conversationChanges = 0;
	for (const [id, version] of after.conversation)
		if (before.conversation.get(id) !== version) conversationChanges++;
	const reviewChanged = [...after.unresolved].some(
		([id, item]) => before.unresolved.get(id)?.version !== item.version,
	);
	const quotaNotice = [...after.userNotices].some(
		([id, version]) => before.userNotices.get(id) !== version,
	);
	return { conversationChanges, reviewChanged, quotaNotice };
}

function baselineFor(
	result: Exclude<PollResult, { kind: "unchanged" }>,
	{ baselineUnresolved }: { baselineUnresolved: boolean },
): WatchBaseline {
	if (result.kind === "run")
		return {
			kind: "run",
			...(result.etag ? { etag: result.etag } : {}),
			...(!result.completed && result.ci ? { ci: result.ci } : {}),
		};
	return {
		kind: "thread",
		seen: baselineUnresolved
			? result.snapshot
			: { ...result.snapshot, unresolved: new Map() },
		...(result.headSha ? { headSha: result.headSha } : {}),
	};
}

function terminalMessage(
	target: WatchTarget,
	result: PollResult,
): { text: string; summary: string } | undefined {
	if (target.kind === "run" && result.kind === "run" && result.completed)
		return {
			text: runResult(target, result),
			summary: result.conclusion.replaceAll("_", " "),
		};
	if (result.kind === "thread" && result.prState && result.prState !== "open")
		return {
			text: `${target.url}: PR ${result.prState}.`,
			summary: "PR " + result.prState,
		};
	return undefined;
}

export type WatchingEntry = WatchEntry & {
	readonly phase: Extract<WatchPhase, { status: "watching" }>;
};

export function startWatch(
	target: WatchTarget,
	result: Exclude<PollResult, { kind: "unchanged" }>,
	now: number,
): WatchingEntry | string {
	const message = terminalMessage(target, result);
	if (message) return `No watch started. ${message.text}`;
	return {
		target,
		baseline: baselineFor(result, { baselineUnresolved: false }),
		phase: {
			status: "watching",
			nextCheckAt: now + (target.kind === "pr" ? 7 : 1) * MINUTE,
		},
	};
}

export function resumeWatch(entry: WatchEntry, now: number): WatchingEntry {
	return { ...entry, phase: { status: "watching", nextCheckAt: now + MINUTE } };
}

export function applyPollSuccess(
	entry: WatchEntry,
	result: PollResult,
	now: number,
): WatchEntry {
	const { target, baseline } = entry;
	const next = resumeWatch(entry, now);
	if (result.kind === "unchanged") {
		if (!result.etag || baseline.kind !== "run") return next;
		return { ...next, baseline: { ...baseline, etag: result.etag } };
	}
	const nextBaseline = baselineFor(result, { baselineUnresolved: true });
	const terminal = terminalMessage(target, result);
	if (terminal)
		return {
			...next,
			pending: {
				summary: terminal.summary,
				agentMessage:
					target.kind === "pr"
						? `${terminal.text} Watch stopped.`
						: terminal.text,
				terminal: true,
				uiWarnings: [],
				nextBaseline,
			},
		};
	if (
		target.kind !== "run" &&
		result.kind === "thread" &&
		baseline.kind === "thread"
	) {
		const { conversationChanges, reviewChanged, quotaNotice } =
			diffThreadSnapshot(baseline.seen, result.snapshot);
		const headChange =
			result.headSha && baseline.headSha && baseline.headSha !== result.headSha
				? { before: baseline.headSha, after: result.headSha }
				: undefined;
		const notifyAgent = conversationChanges || reviewChanged || headChange;
		if (notifyAgent || quotaNotice) {
			const summary = [];
			if (headChange) summary.push("PR updated");
			if (conversationChanges) summary.push("New feedback");
			if (reviewChanged)
				summary.push(
					result.snapshot.unresolved.size + " unresolved review thread(s)",
				);
			if (quotaNotice) summary.push("Review bot quota reached");
			const pending: PendingEvent = {
				summary: summary.join(" · "),
				...(notifyAgent
					? {
							agentMessage: feedbackMessage(
								target,
								result.snapshot,
								conversationChanges,
								headChange,
							),
						}
					: {}),
				uiWarnings: quotaNotice
					? [`Automated review reached a usage limit: ${target.url}`]
					: [],
				terminal: false,
				nextBaseline,
			};
			return { ...next, pending };
		}
	}
	return { ...next, baseline: nextBaseline };
}

export function applyDeliveryOutcome(
	entry: WatchEntry,
	failure: WatchFailure | undefined,
	now: number,
): WatchEntry | undefined {
	if (!entry.pending) return entry;
	if (failure) return applyPollFailure(entry, failure, 0);
	if (entry.pending.terminal) return undefined;
	return {
		target: entry.target,
		baseline: entry.pending.nextBaseline,
		phase: { status: "watching", nextCheckAt: now + MINUTE },
	};
}

export function checkTime(timestamp: number): string {
	return new Date(timestamp).toISOString().slice(0, 19) + "Z";
}

export function formatStatus({ target, phase, pending }: WatchEntry): string {
	const prefix = `${target.url} ${phase.status}${pending ? "; delivery pending" : ""}`;
	if (phase.status === "paused")
		return `${prefix} (${phase.failure.kind}): ${phase.failure.summary}; watch again to resume`;
	if (phase.status === "retrying")
		return `${prefix} (${phase.lastFailure.kind}, attempt ${phase.attempt}): ${phase.lastFailure.summary}; retry ${checkTime(phase.nextCheckAt)}`;
	return `${prefix}; next check ${checkTime(phase.nextCheckAt)}`;
}

export function formatFooter(
	entries: Iterable<WatchEntry>,
): string | undefined {
	const counts = { watching: 0, retrying: 0, paused: 0 };
	for (const entry of entries) counts[entry.phase.status]++;
	const parts = Object.entries(counts)
		.filter(([, count]) => count > 0)
		.map(([state, count]) => `${count} ${state}`);
	return parts.length ? `GitHub: ${parts.join(", ")}` : undefined;
}
