import {
	bool,
	union,
	int,
	lit,
	obj,
	opt,
	SessionId,
	str,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type Dashboard,
	GitHubWatchSettingsId,
	type WatchSummary,
} from "../contract.ts";
import {
	Pin,
	TargetSchema,
	SnapshotFields,
	Snapshot,
	Failure,
	Notice,
	encodeThread,
	decodeThread,
} from "../protocol.ts";
import type { WebhookEvent } from "../webhook/webhook.ts";
import {
	sanitizeDiagnostic,
	type WatchBaseline,
	type WatchEntry,
	type WatchPhase,
} from "../shared/model.ts";
import { failureMessage } from "../shared/notifications.ts";

export const scope = { session: SessionId, settings: GitHubWatchSettingsId };
export const owner = { session: SessionId, conversation: ConversationKey };
export const config = {
	settings: GitHubWatchSettingsId,
	host: str(),
	timeoutSeconds: int(),
};

const common = {
	...owner,
	...config,
	id: str(),
	target: TargetSchema,
	pin: Pin,
	snapshot: obj({
		...SnapshotFields,
		// V3 stored only presence. Preserve it until the first successful refresh.
		reviewQuota: union([SnapshotFields.reviewQuota, bool()]),
	}),
	firstCheck: bool(),
	manualPause: opt(bool()),
	lastCheckAt: opt(int()),
	lastDeliveryAt: opt(int()),
	installation: opt(int()),
};
const Phase = union([
	obj({ status: lit("watching"), nextCheckAt: int() }),
	obj({
		status: lit("retrying"),
		nextCheckAt: int(),
		attempt: int(),
		lastFailure: Failure,
	}),
	obj({ status: lit("paused"), pausedAt: int(), failure: Failure }),
]);
export const Stored = obj({
	...common,
	phase: Phase,
	pending: opt(
		obj({
			...Notice,
			terminal: bool(),
			nextSnapshot: Snapshot,
			refresh: opt(bool()),
		}),
	),
});
export type Stored = Static<typeof Stored>;

type Previous = Omit<Stored, "phase" | "pending"> & {
	pollIntervalMinutes: number;
	nextCheckAt: number;
	error?: string;
	retries?: number;
};

export function migrateWatches(
	old: unknown,
	from: number,
): { items: Stored[] } {
	if (
		from < 1 ||
		from > 4 ||
		!old ||
		typeof old !== "object" ||
		!("items" in old) ||
		!Array.isArray(old.items)
	)
		throw new Error("Invalid GitHub Watch document migration");
	const items: Stored[] = [];
	for (const item of old.items) {
		if (!item || typeof item !== "object" || Array.isArray(item))
			throw new Error("Invalid GitHub watch");
		if (from === 1 && !("pin" in item)) continue;
		const {
			pollIntervalMinutes: _interval,
			nextCheckAt,
			error,
			retries,
			...row
		} = item as Previous;
		const at = row.lastCheckAt ?? nextCheckAt;
		let phase: WatchPhase = { status: "watching", nextCheckAt };
		if (error)
			phase = {
				status: "paused",
				pausedAt: at,
				failure: { kind: "access", summary: sanitizeDiagnostic(error), at },
			};
		else if (retries)
			phase = {
				status: "retrying",
				attempt: retries,
				nextCheckAt,
				lastFailure: {
					kind: "transient",
					summary: "Previous check failed.",
					at,
				},
			};
		items.push({ ...row, phase });
	}
	return { items };
}

export function snapshotOf(baseline: WatchBaseline): Snapshot {
	if (baseline.kind === "thread")
		return encodeThread(baseline.seen, baseline.headSha);
	return {
		headSha: "",
		conversation: [],
		unresolved: [],
		reviewQuota: [],
		...(baseline.etag && { etag: baseline.etag }),
		...(baseline.ci && { ci: baseline.ci }),
	};
}

function baselineOf(
	w: Stored,
	snapshot: Stored["snapshot"],
	current?: Snapshot,
): WatchBaseline {
	if (w.target.kind === "run")
		return {
			kind: "run",
			...(snapshot.etag && { etag: snapshot.etag }),
			...(snapshot.ci && { ci: snapshot.ci }),
		};
	const reviewQuota =
		typeof snapshot.reviewQuota === "boolean"
			? snapshot.reviewQuota
				? (current?.reviewQuota ?? [])
				: []
			: snapshot.reviewQuota;
	return {
		kind: "thread",
		...(snapshot.headSha && { headSha: snapshot.headSha }),
		seen: decodeThread({
			...snapshot,
			reviewQuota,
			unresolved: w.firstCheck && current ? [] : snapshot.unresolved,
		}),
	};
}

export function entryFor(w: Stored, current?: Snapshot): WatchEntry {
	const { target, phase, pending } = w;
	return {
		target,
		phase,
		baseline: baselineOf(w, w.snapshot, current),
		...(pending && {
			pending: {
				...(pending.kind === "update" && { agentMessage: pending.text }),
				summary: pending.summary,
				uiWarnings: pending.kind === "quota" ? [pending.summary] : [],
				nextBaseline: baselineOf(w, pending.nextSnapshot),
				terminal: pending.terminal,
			},
		}),
	};
}

export function paused(w: Stored) {
	return w.phase.status === "paused" || !!w.manualPause;
}

export function resume(w: Stored) {
	delete w.manualPause;
	w.phase = { status: "watching", nextCheckAt: Date.now() };
}

const reconciliation = 15 * 60_000;
export function nextCheck(w: Stored, configured: boolean, now: number) {
	if (
		configured &&
		w.installation !== undefined &&
		w.lastDeliveryAt !== undefined &&
		now < w.lastDeliveryAt + reconciliation
	)
		return w.lastDeliveryAt + reconciliation;
	return now + 60_000;
}

export function nudge(w: Stored, event: WebhookEvent, now: number) {
	if (w.host !== "github.com") return false;
	if ("repo" in event) {
		if (
			w.target.repo !== event.repo.toLowerCase() ||
			w.target.kind !== event.kind ||
			w.target.number !== event.number
		)
			return false;
		w.installation = event.installation;
		w.lastDeliveryAt = now;
	} else {
		if (
			w.installation !== event.installation ||
			(event.removed &&
				!event.removed.some((repo) => repo.toLowerCase() === w.target.repo))
		)
			return false;
		delete w.installation;
	}
	if (w.pending) w.pending.refresh = true;
	else if (!w.manualPause && w.phase.status === "watching")
		w.phase.nextCheckAt = Math.min(w.phase.nextCheckAt, now);
	return true;
}

export function summary(w: Stored): WatchSummary {
	const quota = w.snapshot.reviewQuota;
	const phase = w.phase;
	const failure =
		phase.status === "paused"
			? phase.failure
			: phase.status === "retrying"
				? phase.lastFailure
				: undefined;
	return {
		...w.target,
		nextCheckAt: phase.status === "paused" ? phase.pausedAt : phase.nextCheckAt,
		paused: paused(w),
		pending: !!w.pending,
		retrying: phase.status === "retrying",
		...(failure ? { error: failureMessage(failure) } : {}),
		...(w.snapshot.headSha ? { headSha: w.snapshot.headSha } : {}),
		unresolved: w.snapshot.unresolved.length,
		reviewQuota: typeof quota === "boolean" ? quota : quota.length > 0,
		...(Array.isArray(quota) && { reviewQuotaCount: quota.length }),
	};
}
export function row(w: Stored): Dashboard["watches"][number] {
	return {
		...summary(w),
		id: w.id,
		conversation: w.conversation,
		...(w.lastCheckAt !== undefined ? { lastCheckAt: w.lastCheckAt } : {}),
		...(w.snapshot.ci ? { ci: w.snapshot.ci } : {}),
	};
}
