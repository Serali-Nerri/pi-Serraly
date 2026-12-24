import { randomUUID } from "node:crypto";
import { withAbortSignal, type Context } from "@earendil-works/pi-roam/v1";
import type { RoamContext } from "../plugin.ts";
import { GitHubReader, decodeResult } from "../protocol.ts";
import type { WatchFailure } from "../shared/model.ts";
import {
	applyDeliveryOutcome,
	applyPollFailure,
	applyPollSuccess,
} from "../shared/policy.ts";
import { type Stored, entryFor, nextCheck, snapshotOf } from "./schedule.ts";
import { webhookConfigured } from "../webhook/webhook.ts";

type Outcome =
	| { failure: WatchFailure }
	| { requestId: string; kind: "update"; submissionId: number }
	| { requestId: string; kind: "quota" }
	| { result: Parameters<typeof decodeResult>[0] };

export async function poll(
	w: Stored,
	ctx: RoamContext,
	job: Context,
): Promise<Outcome> {
	const {
		session,
		conversation,
		host,
		settings,
		target,
		pin,
		timeoutSeconds,
		pending,
	} = w;
	const input = {
		conversation,
		settings,
		host,
		timeoutSeconds,
		thread: target.url,
		pin,
	};
	try {
		const reader = await ctx.get(
			GitHubReader,
			{ session },
			{ readyTimeout: 30000 },
		);
		job.abortSignal?.throwIfAborted();
		if (pending) {
			const { text, summary, requestId, kind } = pending;
			return await reader.deliver(
				{ input, text, summary, requestId, kind },
				withAbortSignal(
					AbortSignal.timeout(Math.max(timeoutSeconds * 1000, 30000)),
					job,
				),
			);
		}
		return await reader.check(
			{ ...input, ...(w.snapshot.etag && { etag: w.snapshot.etag }) },
			withAbortSignal(
				AbortSignal.timeout(Math.max(timeoutSeconds * 4000, 60000)),
				job,
			),
		);
	} catch {
		job.abortSignal?.throwIfAborted();
		return {
			failure: {
				kind: pending ? "delivery" : "transient",
				summary: pending
					? "No delivery receipt received."
					: "Could not reach the conversation machine.",
				at: Date.now(),
			},
		};
	}
}

// A tick performs one remote operation. A newly staged notice is eligible on
// the next tick, after this transaction commits, just like one found on restart.
export function update(
	w: Stored,
	before: Stored,
	outcome: Outcome,
	now: number,
): "keep" | "remove" {
	if ("failure" in outcome) {
		w.phase = applyPollFailure(
			entryFor(w),
			{ ...outcome.failure, at: now },
			Math.random(),
		).phase;
		return "keep";
	}
	let refresh = false;
	if ("result" in outcome) {
		const { result } = outcome;
		const entry = entryFor(
			w,
			result.kind === "thread" ? result.snapshot : undefined,
		);
		const next = applyPollSuccess(entry, decodeResult(result), now);
		w.lastCheckAt = now;
		refresh =
			w.lastDeliveryAt !== before.lastDeliveryAt ||
			w.installation !== before.installation;
		if (next.pending) {
			const { agentMessage, summary, nextBaseline, terminal } = next.pending;
			const { repo, kind, number } = w.target;
			const label = kind === "pr" ? "PR" : kind === "run" ? "Run" : "Issue";
			w.pending = {
				requestId: "ghw-" + randomUUID(),
				text: agentMessage ?? "",
				kind: agentMessage ? "update" : "quota",
				summary: repo + " · " + label + " #" + number + " · " + summary,
				nextSnapshot: snapshotOf(nextBaseline),
				terminal,
				...(refresh && { refresh }),
			};
			w.phase = { status: "watching", nextCheckAt: now };
			return "keep";
		}
		w.snapshot = snapshotOf(next.baseline);
	} else {
		if (
			!w.pending ||
			w.pending.requestId !== outcome.requestId ||
			w.pending.kind !== outcome.kind
		)
			return "keep";
		const next = applyDeliveryOutcome(entryFor(w), undefined, now);
		if (!next) return "remove";
		w.snapshot = snapshotOf(next.baseline);
		refresh = !!w.pending.refresh;
		delete w.pending;
	}
	w.firstCheck = false;
	w.phase = {
		status: "watching",
		nextCheckAt: refresh ? now : nextCheck(w, webhookConfigured(), now),
	};
	return "keep";
}
