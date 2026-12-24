import { randomUUID } from "node:crypto";

import {
	arr,
	bool,
	contribute,
	int,
	method,
	oneOf,
	union,
	obj,
	opt,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";

import { Dashboard, WatchSummary } from "../contract.ts";
import {
	config,
	owner,
	scope,
	Stored,
	summary,
	row,
	nudge,
	migrateWatches,
	resume,
	snapshotOf,
	paused,
} from "./schedule.ts";

import { type RoamFacetHost, githubWatchPlugin } from "../plugin.ts";
import { GitHubReader, decodeResult } from "../protocol.ts";
import { parseTargetInput } from "../shared/model.ts";
import { startWatch, checkTime } from "../shared/policy.ts";
import { failureMessage } from "../shared/notifications.ts";
import { pollDue, dispatch } from "./poller.ts";

const bucket = obj({ items: arr(Stored) });
const Watches = githubWatchPlugin.document("watches", {
	schema: bucket,
	version: 5,
	keyed: true,
	persist: true,
	initial: (): Static<typeof bucket> => ({ items: [] }),
	migrate: migrateWatches,
	checkpointWhen: () => true,
});

export const WatchStore = githubWatchPlugin.local("store", {
	version: 6,
	params: {},
	members: {
		poll: method(obj({}), int()),
		dashboard: method(obj({ ...scope, canControl: bool() }), Dashboard),
		control: method(
			obj({ ...scope, id: str(), action: oneOf("pause", "resume", "cancel") }),
			bool(),
		),
		nudge: method(
			union([
				obj({
					installation: int(),
					repo: str(),
					kind: oneOf("issue", "pr", "run"),
					number: int(),
				}),
				obj({ installation: int(), removed: opt(arr(str())) }),
			]),
			int(),
		),
		watch: method(
			obj({
				...owner,
				...config,
				thread: str(),
				environment: str(),
			}),
			str(),
		),
		status: method(obj(owner), arr(WatchSummary)),
		cancel: method(obj({ ...owner, host: str(), thread: opt(str()) }), str()),
		removeSession: method(obj({ session: SessionId }), int()),
	},
});

function matches(w: Stored, who: Pick<Stored, "session" | "conversation">) {
	return w.session === who.session && w.conversation === who.conversation;
}

function sameTarget(w: Stored, host: string, thread: string) {
	if (w.target.url === thread) return true;
	if (w.host !== host) return false;
	const parsed = parseTargetInput(thread, host);
	return (
		parsed.repo === w.target.repo &&
		parsed.number === w.target.number &&
		(parsed.kind === "run") === (w.target.kind === "run")
	);
}

export function serveStore(host: RoamFacetHost) {
	host.serve(WatchStore, (_params, self) => {
		const docs = self.document(Watches);
		const key = "global";
		const watches = docs.at(key);
		const running = new Map<string, AbortController>();
		return {
			dashboard: async ({ session, canControl }) => ({
				canControl,
				watches: watches.value.items
					.filter((w) => w.session === session)
					.map(row),
			}),
			control: async ({ settings, session, id, action }, ctx) => {
				let changed = false;
				await docs.change(
					key,
					(draft) => {
						const index = draft.items.findIndex(
							(w) => w.id === id && w.session === session,
						);
						const w = draft.items[index];
						if (!w || (action !== "cancel" && w.settings !== settings)) return;
						if (action === "cancel") draft.items.splice(index, 1);
						else if (action === "pause") {
							if (paused(w)) return;
							w.manualPause = true;
						} else {
							if (!paused(w)) return;
							resume(w);
						}
						changed = true;
					},
					ctx,
				);
				if (changed) running.get(id)?.abort();
				return changed;
			},
			nudge: async (event, ctx) => {
				const now = Date.now();
				let count = 0;
				await docs.change(
					key,
					(draft) => {
						for (const item of draft.items)
							if (nudge(item, event, now)) count++;
					},
					ctx,
				);
				return count;
			},
			poll: async (_, ctx) => {
				const change = async (apply: (items: Stored[]) => void) => {
					await docs.change(key, (draft) => apply(draft.items), ctx);
				};
				return pollDue(() => watches.value.items, running, change, ctx);
			},
			watch: async (input, ctx) => {
				const {
					session,
					conversation,
					thread,
					environment,
					host: ghHost,
					timeoutSeconds,
					settings,
				} = input;
				parseTargetInput(thread, ghHost);
				const find = (w: Stored) =>
					matches(w, input) && sameTarget(w, ghHost, thread);
				const previous = watches.value.items.find(find);
				if (previous) {
					if (previous.settings !== settings || previous.host !== ghHost)
						throw new Error(
							"Original GitHub Watch settings changed. Cancel before starting a different watch.",
						);
					if (!paused(previous))
						return previous.target.url + ": already watching";
					await docs.change(
						key,
						(draft) => {
							const item = draft.items.find((w) => w.id === previous.id);
							if (!item || !paused(item))
								throw new Error("Watch changed during setup. Check status.");
							resume(item);
						},
						ctx,
					);
					return (
						previous.target.url +
						": resumed; original access will be verified before " +
						(previous.pending ? "delivery." : "checking.")
					);
				}
				const reader = await ctx.get(GitHubReader, { session });
				const checked = await reader.check(
					{
						conversation,
						environment,
						host: ghHost,
						timeoutSeconds,
						settings,
						thread,
					},
					ctx,
				);
				if ("failure" in checked)
					throw new Error(failureMessage(checked.failure));
				const { target, pin } = checked;
				const lastCheckAt = Date.now();
				const result = decodeResult(checked.result);
				if (result.kind === "unchanged")
					throw new Error("Missing initial run state. Retry the watch.");
				const entry = startWatch(target, result, lastCheckAt);
				if (typeof entry === "string") return entry;
				let message =
					target.url +
					": watching. First check " +
					checkTime(entry.phase.nextCheckAt);
				await docs.change(
					key,
					(draft) => {
						if (draft.items.some(find)) {
							message = target.url + ": already watching";
							return;
						}
						draft.items.push({
							session,
							conversation,
							target,
							pin,
							id: randomUUID(),
							settings,
							host: ghHost,
							timeoutSeconds,
							phase: entry.phase,
							lastCheckAt,
							firstCheck: true,
							snapshot:
								checked.result.kind === "thread"
									? checked.result.snapshot
									: snapshotOf(entry.baseline),
						});
					},
					ctx,
				);
				return message;
			},
			status: async (who) =>
				watches.value.items.filter((w) => matches(w, who)).map(summary),
			cancel: async (input, ctx) => {
				const { thread } = input;
				if (thread !== undefined && !thread.trim())
					throw new Error("Supply a target or omit thread to cancel all.");
				const ids: string[] = [];
				await docs.change(
					key,
					(draft) => {
						const exact =
							thread !== undefined &&
							draft.items.some(
								(w) => matches(w, input) && w.target.url === thread,
							);
						draft.items = draft.items.filter((w) => {
							if (!matches(w, input)) return true;
							if (thread !== undefined) {
								const selected = exact
									? w.target.url === thread
									: sameTarget(w, input.host, thread);
								if (!selected) return true;
							}
							ids.push(w.id);
							return false;
						});
					},
					ctx,
				);
				for (const id of ids) running.get(id)?.abort();
				return thread
					? (ids.length ? "Cancelled " : "Not watching ") + thread
					: "Cancelled " + ids.length + " watch(es).";
			},
			removeSession: async ({ session }, ctx) => {
				const ids = watches.value.items
					.filter((w) => w.session === session)
					.map((w) => w.id);
				await docs.change(
					key,
					(draft) => {
						draft.items = draft.items.filter((w) => w.session !== session);
					},
					ctx,
				);
				for (const id of ids) running.get(id)?.abort();
				return ids.length;
			},
		};
	});
	contribute(host, githubWatchPlugin.id("poller"), (part) => {
		const store = part.get(WatchStore, {});
		part.onLive((ctx) => dispatch(ctx.abortSignal, () => store.poll({}, ctx)));
	});
}
