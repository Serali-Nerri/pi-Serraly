import type { RoamContext } from "../plugin.ts";
import { setTimeout as delay } from "node:timers/promises";
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { type Stored, paused } from "./schedule.ts";
import { poll, update } from "./updates.ts";

type Change = (apply: (items: Stored[]) => void) => Promise<void>;
const concurrency = 8;

function deadline(w: Stored) {
	return w.manualPause || w.phase.status === "paused"
		? Infinity
		: w.phase.nextCheckAt;
}

export async function pollDue(
	items: () => readonly Stored[],
	running: Map<string, AbortController>,
	change: Change,
	ctx: RoamContext,
) {
	const now = Date.now();
	const candidates = items().filter(
		(w) => !running.has(w.id) && deadline(w) <= now,
	);
	if (!candidates.length || running.size >= concurrency) return 0;
	const things = await ctx.get(Things, {});
	const workspaces = [...new Set(candidates.map((w) => w.session))];
	const live = new Set(
		(await things.archivedOf({ workspaces }, ctx))
			.filter((x) => !x.archived)
			.map((x) => x.workspace),
	);
	const ready: Promise<void>[] = [];
	for (const { id, session, conversation } of candidates.sort(
		(a, b) => deadline(a) - deadline(b),
	)) {
		if (running.size >= concurrency || ready.length >= concurrency) break;
		if (!live.has(session)) continue;
		const choice = await ctx.get(ConversationChoice, { session, conversation });
		if (choice.archived.value || running.has(id) || running.size >= concurrency)
			continue;
		// The owner can pause or cancel while the session state is loading.
		const current = items().find((w) => w.id === id);
		if (!current || deadline(current) > now) continue;
		ready.push(checkDue(current, running, change, ctx, choice.archived));
	}
	await Promise.all(ready);
	return ready.length;
}

async function checkDue(
	w: Stored,
	running: Map<string, AbortController>,
	change: Change,
	ctx: RoamContext,
	archived: { readonly value: boolean },
) {
	const { id, session } = w;
	const active = new AbortController();
	running.set(id, active);
	const job = withAbortSignal(active.signal, ctx);
	try {
		const outcome = await poll(w, ctx, job);
		const things = await ctx.get(Things, {});
		const [state] = await things.archivedOf({ workspaces: [session] }, job);
		if (!state || state.archived || archived.value) return;
		await change((items) => {
			const index = items.findIndex((item) => item.id === id);
			const item = items[index];
			if (
				!item ||
				paused(item) ||
				job.abortSignal?.aborted ||
				item.pending?.requestId !== w.pending?.requestId
			)
				return;
			if (update(item, w, outcome, Date.now()) === "remove")
				items.splice(index, 1);
		});
	} catch (error) {
		if (!job.abortSignal?.aborted)
			console.error("GitHub Watch state update failed", error);
	} finally {
		running.delete(id);
	}
}

// One slow machine must not block a webhook for a different watch.
export async function dispatch(
	signal: AbortSignal | undefined,
	tick: () => Promise<number>,
) {
	const pending = new Set<Promise<void>>();
	function failed(error: unknown) {
		if (!signal?.aborted)
			console.error("GitHub Watch store poll failed", error);
	}
	try {
		while (!signal?.aborted) {
			if (pending.size < concurrency) {
				const batch = tick()
					.then(() => {}, failed)
					.finally(() => pending.delete(batch));
				pending.add(batch);
			}
			await delay(2000, undefined, { signal });
		}
	} finally {
		await Promise.allSettled(pending);
	}
}
