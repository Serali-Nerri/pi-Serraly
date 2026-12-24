import {
	bool,
	method,
	obj,
	oneOf,
	plugin as definePlugin,
	Session,
	SessionId,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

type Plugin = ReturnType<typeof definePlugin>;

/** Persistent's names in one plugin. PCC and the Codex provider each make their own. */
export function persistentContract(plugin: Plugin) {
	return {
		id: plugin.id("persistent"),
		Reminder: plugin.entry<{ time: number }>("persistent-reminder"),
		Mode: plugin.remote("persistent", {
			version: 1,
			params: { session: SessionId, conversation: ConversationKey },
			hostAddress: ({ session }) => Session({ session }),
			admission: obj({}),
			state: {
				status: whileFollowed(oneOf("hidden", "off", "on", "paused")),
			},
			methods: { select: method(obj({ enabled: bool() }), bool()) },
			ticks: {
				read: { gives: ["status"] },
				send: { gives: ["read", "select"] },
			},
		}),
	};
}
export type PersistentContract = ReturnType<typeof persistentContract>;

/**
 * PCC runs Persistent for every model. True while it does in this session, so
 * the Codex provider only adds its effort setting. Shared token, as PCC's others.
 */
export const PccPersistent = definePlugin("howaboua.pcc").registry<
	true | undefined,
	boolean
>("persistent-owner", { version: 1 });
