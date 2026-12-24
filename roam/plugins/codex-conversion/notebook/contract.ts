import {
	arr,
	bool,
	method,
	nullable,
	obj,
	oneOf,
	Session,
	SessionId,
	type Static,
	str,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { pccPlugin } from "../plugin.ts";
import { MAX_NOTEBOOK_BYTES } from "../shared/notebook-file.ts";

const Item = obj({
	name: str(),
	kind: oneOf("script", "value"),
	usage: str(),
	description: str(),
	source: str(),
});
export type NotebookViewItem = Static<typeof Item>;
const View = obj({
	items: arr(Item),
	/** Why the file as it stands does not load. */
	problem: nullable(str()),
	/** Whether this conversation's agent uses it. */
	shared: bool(),
});
export type NotebookView = Static<typeof View>;
const source = str({ max: MAX_NOTEBOOK_BYTES });

/** The project notebook at one conversation's folder. */
export const NotebookSession = pccPlugin.remote("notebook", {
	version: 2,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { view: whileFollowed(nullable(View)) },
	methods: {
		/** `was`: the source the edit started from. False when the item changed since. */
		save: method(
			obj({ name: nullable(str()), was: nullable(source), source }),
			bool(),
		),
		remove: method(obj({ name: str(), was: source }), bool()),
	},
	ticks: {
		read: { gives: ["view"] },
		send: { gives: ["read", "save", "remove"] },
	},
});
