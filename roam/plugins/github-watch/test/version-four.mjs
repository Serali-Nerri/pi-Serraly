import {
	arr,
	bool,
	defineFacet,
	int,
	method,
	obj,
	oneOf,
	opt,
	plugin,
	SessionId,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";

const watch = plugin("howaboua.github-watch");
const revision = { id: str(), version: str() };
const record = obj({
	session: SessionId,
	conversation: ConversationKey,
	settings: str(),
	host: str(),
	timeoutSeconds: int(),
	pollIntervalMinutes: int(),
	id: str(),
	target: obj({
		repo: str(),
		number: int(),
		url: str(),
		kind: oneOf("pr", "issue", "run"),
	}),
	pin: obj({ machine: MachineId, account: str() }),
	nextCheckAt: int(),
	snapshot: obj({
		ci: opt(str()),
		headSha: str(),
		conversation: arr(obj(revision)),
		reviewQuota: union([arr(obj(revision)), bool()]),
		unresolved: arr(obj({ ...revision, url: str() })),
	}),
	firstCheck: bool(),
	manualPause: opt(bool()),
	error: opt(str()),
	lastCheckAt: opt(int()),
	lastDeliveryAt: opt(int()),
	installation: opt(int()),
	retries: opt(int()),
});
const watches = watch.document("watches", {
	schema: obj({ items: arr(record) }),
	version: 4,
	keyed: true,
	persist: true,
	initial: () => ({ items: [] }),
	checkpointWhen: () => true,
});
export const Previous = watch.local("store", {
	version: 5,
	params: {},
	members: { put: method(record) },
});
export default defineFacet((host) => {
	host.serve(Previous, (_params, self) => {
		const docs = self.document(watches);
		return {
			put: async (item, ctx) => {
				await docs.change(
					"global",
					(draft) => {
						draft.items.push(item);
					},
					ctx,
				);
				return null;
			},
		};
	});
});
