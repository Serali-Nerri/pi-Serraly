import {
	contribute,
	type defineFacet,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import {
	type ConversationKey,
	conversationId,
	type ModelChoice,
} from "@earendil-works/pi-roam/v1/harness";
import {
	admitBySessionAccess,
	type Agent,
	type Api,
	defineExtension,
	GenerationTask,
	hook,
	LiveDoc,
	type Model,
} from "@earendil-works/pi-roam/v1/worker";
import {
	type HarnessTool,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import type { PersistentContract } from "./contract.ts";
import { persistentDoc, persistentMessages } from "./context.ts";
import { persistentSleep } from "./sleep.ts";

type Host = Parameters<Parameters<typeof defineFacet>[0]>[0];

/**
 * Persistent for one session: the selection, its instructions and the sleep
 * tool. `offers` answers for the main conversation's chosen model, `runs` for
 * the model of a request. The plugin installs the tools and the extension.
 */
export function createPersistent(
	host: Host,
	{
		contract: { id, Mode, Reminder },
		offers,
		runs,
	}: {
		contract: PersistentContract;
		offers: (choice: ModelChoice) => boolean;
		runs: (agent: Agent, model: Model<Api> | undefined) => boolean;
	},
) {
	const Doc = persistentDoc(id);
	let open: OpenHarness | undefined;
	let main: ConversationKey | undefined;
	let choice: ModelChoice | null = null;
	let selected = false;
	const listeners = new Set<() => void>();
	const refreshes = new Set<() => void>();
	const offered = () => !!choice && offers(choice);
	const active = () => selected && offered();
	function changed() {
		// Each call can add its replacement, so walk what is there now.
		for (const listener of [...listeners]) listener();
		for (const refresh of [...refreshes]) refresh();
	}
	contribute(host, id + "-watch", (part) => {
		part.on(part.registry(SessionSettings), ({ value }) => {
			const known = value?.known && !value.ended ? value : undefined;
			main = known?.main;
			choice = known
				? (known.conversations.get(known.main)?.model ?? known.model)
				: null;
			changed();
		});
		part.on(part.registry(SessionHarness), async ({ value }, ctx) => {
			open = value;
			selected = false;
			const state = await value?.durable.snapshot(Doc, ctx);
			if (open === value) {
				selected = state?.enabled ?? false;
				changed();
			}
		});
	});
	const isMain = (
		conversation: Parameters<typeof conversationId>[0] | string,
	) => !!main && conversation === main;
	host.serve(
		Mode,
		({ conversation }, _principal, _admitted, obj) => {
			const status = obj.writable<"hidden" | "on" | "paused" | "off">("hidden");
			function sync() {
				const next = !isMain(conversation)
					? "hidden"
					: !offered()
						? selected
							? "paused"
							: "hidden"
						: selected
							? "on"
							: "off";
				if (status.value !== next) status.set(next);
			}
			obj.onLive(async (ctx) => {
				listeners.add(sync);
				sync();
				try {
					await untilAborted(ctx);
				} finally {
					listeners.delete(sync);
				}
			});
			return {
				status: () => obj.derive([status], ([v]) => v),
				select: async ({ enabled }, ctx) => {
					if (!open || !isMain(conversation) || (enabled && !offered()))
						return false;
					const ok = await open.durable.commit(async (tx) => {
						if ((await tx.doc(LiveDoc, conversationId(conversation))).run)
							return false;
						const state = await tx.doc(Doc);
						state.enabled = enabled;
						return true;
					}, ctx);
					if (ok) {
						selected = enabled;
						changed();
					}
					return ok;
				},
			};
		},
		{ admit: admitBySessionAccess(Mode) },
	);
	return {
		changed,
		active,
		/** The main conversation, for request hooks. */
		main: () => (main ? conversationId(main) : undefined),
		tools: (): HarnessTool[] =>
			active() ? [persistentSleep(active, listeners)] : [],
		again(refresh: () => void) {
			refreshes.add(refresh);
			for (const listener of listeners) listener();
			return () => {
				refreshes.delete(refresh);
			};
		},
		/** Adds the instructions, the budget and the time to main requests. */
		extension: (inUse: () => boolean) =>
			defineExtension({
				name: id,
				hooks: [
					hook(GenerationTask, {
						async beforeRequest({ messages }, api, ctx) {
							if (!inUse() || !open || !main) return;
							if (api.conversationId !== conversationId(main)) return;
							if (
								!selected &&
								!messages.some(
									(m) =>
										m.role === "system" &&
										typeof m.content === "string" &&
										m.content.startsWith("<persistent_mode>"),
								)
							)
								return;
							const agent = await api.agent(ctx);
							const ref = agent.model;
							return persistentMessages(
								Doc,
								Reminder,
								open.durable,
								api,
								ctx,
								messages,
								!!ref &&
									runs(agent, api.models.getModel(ref.provider, ref.modelId)),
							);
						},
					}),
				],
			}),
	};
}
