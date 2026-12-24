import {
	arr,
	int,
	lit,
	method,
	obj,
	oneOf,
	opt,
	Session,
	SessionId,
	str,
	union,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { GitHubWatchSettingsId } from "./contract.ts";
import { githubWatchPlugin } from "./plugin.ts";
import type { ThreadSnapshot, PollResult } from "./shared/model.ts";

const revision = { id: str(), version: str() };
export const SnapshotFields = {
	ci: opt(str()),
	etag: opt(str()),
	headSha: str(),
	conversation: arr(obj(revision)),
	reviewQuota: arr(obj(revision)),
	unresolved: arr(obj({ ...revision, url: str() })),
};
export const Snapshot = obj(SnapshotFields);
export type Snapshot = Static<typeof Snapshot>;

export function encodeThread(snapshot: ThreadSnapshot, headSha = ""): Snapshot {
	return {
		headSha,
		conversation: Array.from(snapshot.conversation, ([id, version]) => ({
			id,
			version,
		})),
		reviewQuota: Array.from(snapshot.userNotices, ([id, version]) => ({
			id,
			version,
		})),
		unresolved: Array.from(snapshot.unresolved, ([id, item]) => ({
			id,
			...item,
		})),
	};
}

export function decodeThread(snapshot: Snapshot): ThreadSnapshot {
	return {
		conversation: new Map(
			snapshot.conversation.map(({ id, version }) => [id, version]),
		),
		userNotices: new Map(
			snapshot.reviewQuota.map(({ id, version }) => [id, version]),
		),
		unresolved: new Map(
			snapshot.unresolved.map(({ id, version, url }) => [id, { version, url }]),
		),
	};
}

const Result = union([
	obj({
		kind: lit("thread"),
		snapshot: Snapshot,
		prState: opt(oneOf("open", "closed", "merged")),
	}),
	obj({
		kind: lit("run"),
		completed: lit(false),
		etag: opt(str()),
		ci: opt(str()),
	}),
	obj({
		kind: lit("run"),
		completed: lit(true),
		etag: opt(str()),
		conclusion: str(),
		attempt: int(),
	}),
	obj({ kind: lit("unchanged"), etag: opt(str()) }),
]);
export function decodeResult(result: Static<typeof Result>): PollResult {
	if (result.kind !== "thread") return result;
	const { snapshot, ...state } = result;
	return {
		...state,
		snapshot: decodeThread(snapshot),
		...(snapshot.headSha && { headSha: snapshot.headSha }),
	};
}

export const Failure = obj({
	kind: oneOf(
		"transient",
		"rate_limit",
		"cli",
		"auth",
		"access",
		"parse",
		"delivery",
	),
	summary: str(),
	at: int(),
	retryAfterMs: opt(int()),
});
const failed = obj({ failure: Failure });
export const Pin = obj({ machine: MachineId, account: str() });
export const TargetSchema = obj({
	repo: str(),
	number: int(),
	url: str(),
	kind: oneOf("pr", "issue", "run"),
});
const source = {
	conversation: ConversationKey,
	host: str(),
	timeoutSeconds: int(),
	settings: GitHubWatchSettingsId,
	thread: str(),
};
const Request = obj({
	...source,
	pin: opt(Pin),
	environment: opt(str()),
	etag: opt(str()),
});
export type Request = Static<typeof Request>;
export const Notice = {
	text: str(),
	summary: str(),
	requestId: str(),
	kind: oneOf("update", "quota"),
};

export const GitHubReader = githubWatchPlugin.remote(
	"reader",
	{
		version: 6,
		params: { session: SessionId },
		hostAddress: ({ session }) => Session({ session }),
		admission: obj({}),
		methods: {
			deliver: method(
				obj({ input: obj({ ...source, pin: Pin }), ...Notice }),
				union([
					failed,
					obj({
						requestId: str(),
						kind: lit("update"),
						submissionId: int(),
					}),
					obj({ requestId: str(), kind: lit("quota") }),
				]),
			),
			check: method(
				Request,
				union([
					obj({ target: TargetSchema, pin: Pin, result: Result }),
					failed,
				]),
			),
		},
	},
	{ linger: false },
);
