// Public contract of howaboua.github-watch: settings kind and worker-callable watch methods.

import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	int,
	method,
	obj,
	oneOf,
	opt,
	SessionId,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import {
	AgentTools,
	ConversationKey,
} from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { githubWatchPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const DEFAULT_GH_HOST = "github.com";
export const DEFAULT_TIMEOUT_SECONDS = 30;

const summary = {
	url: str(),
	repo: str(),
	kind: oneOf("issue", "pr", "run"),
	number: int(),
	paused: bool(),
	pending: bool(),
	retrying: bool(),
	nextCheckAt: int(),
	headSha: opt(str()),
	unresolved: int(),
	error: opt(str()),
	reviewQuota: bool(),
	reviewQuotaCount: opt(int()),
};
export const WatchSummary = obj(summary);
export type WatchSummary = Static<typeof WatchSummary>;

export const Dashboard = obj({
	canControl: bool(),
	watches: arr(
		obj({
			...summary,
			id: str(),
			conversation: ConversationKey,
			lastCheckAt: opt(int()),
			ci: opt(str()),
		}),
	),
});
export type Dashboard = Static<typeof Dashboard>;

/** GitHub Watch settings kind (`howaboua.github-watch.settings`). */
export const GitHubWatchSettingsKind = githubWatchPlugin.thing("settings", {
	implements: AgentTools,
	version: 7,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: {
		webhookConfigured: bool(),
		enabled: bool(),
		repoFilter: str(),
		ghHost: str(),
	},
	methods: {
		dashboard: method(obj({ session: SessionId }), Dashboard),
		control: method(
			obj({
				session: SessionId,
				id: str(),
				action: oneOf("pause", "resume", "cancel"),
			}),
			bool(),
		),
		setEnabled: method(obj({ enabled: bool() }), bool()),
		setConfig: method(
			obj({
				repoFilter: opt(str({ max: 2048 })),
				ghHost: opt(str({ max: 256 })),
			}),
			obj({
				repoFilter: str(),
				ghHost: str(),
			}),
		),
		watch: method(
			obj({
				session: SessionId,
				conversation: ConversationKey,
				environment: str(),
				thread: str({ min: 1, max: 512 }),
			}),
			str(),
		),
		status: method(
			obj({ session: SessionId, conversation: ConversationKey }),
			arr(WatchSummary),
		),
		cancel: method(
			obj({
				session: SessionId,
				conversation: ConversationKey,
				thread: opt(str()),
			}),
			str(),
		),
	},
	ticks: {
		manage: {
			label: messages.message("tickManage"),
			for: "people",
			gives: ["dashboard", "control"],
			atLeast: editor,
		},
		use: {
			label: messages.message("tickUse"),
			for: "agents",
			gives: ["enabled", "repoFilter", "ghHost", "watch", "status", "cancel"],
			atLeast: viewer,
		},
		configure: {
			label: messages.message("tickConfigure"),
			for: "people",
			gives: [
				"webhookConfigured",
				"enabled",
				"repoFilter",
				"ghHost",
				"setEnabled",
				"setConfig",
			],
			atLeast: editor,
		},
	},
	input: obj({}),
	seed: { name: "GitHub Watch", input: {} },
});

export type GitHubWatchSettingsId = IdOf<typeof GitHubWatchSettingsKind>;
export const GitHubWatchSettingsId = str<GitHubWatchSettingsId>();
