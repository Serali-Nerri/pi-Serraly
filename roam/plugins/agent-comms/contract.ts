// Public contract of howaboua.comms: settings kind, worker-served session remote, and shared schemas (browser-safe).

import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Session,
	SessionId,
	type Static,
	str,
	union,
	viewer,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import {
	AgentTools,
	ConversationKey,
} from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import {
	IDLE_ROLLOVER_PRESETS,
	RECOMMENDED_NOTES,
	ROLLOVER_TAILS,
} from "./shared/settings.ts";
import { commsPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

/** Toggleable comms tools in `CommsSettingsKind`. */
export const COMMS_SWITCHES = [
	"notes",
	"history",
	"new-context",
	"board",
] as const;

/** A single comms switch name. */
export const CommsSwitch = oneOf(...COMMS_SWITCHES);

/** A single comms switch name (see `CommsSwitch`). */
export type CommsSwitch = (typeof COMMS_SWITCHES)[number];

/** Disabled comms switches (`absent`: enabled). */
export const CommsDisabled = arr(CommsSwitch);

export { IDLE_ROLLOVER_PRESETS, ROLLOVER_TAILS };
export const RolloverTailMode = oneOf(...ROLLOVER_TAILS);
export type RolloverTailMode = Static<typeof RolloverTailMode>;

/** Agent-initiated `new_context` policy. */
export const NEW_WINDOW_REQUESTS = ["unrestricted", "off"] as const;
export const NewWindowRequests = oneOf(...NEW_WINDOW_REQUESTS);
export type NewWindowRequests = Static<typeof NewWindowRequests>;

/** Comms settings values. */
export const COMMS_FIELDS = {
	taskBoundaryReminderTokens: int({ min: 0 }),
	idleRolloverMinutes: int({ min: 0 }),
	rolloverTail: RolloverTailMode,
	newWindowRequests: NewWindowRequests,
	normalCompaction: bool(),
	taskCompletionRollover: bool(),
	rankedHistorySearch: bool(),
	noteSaveMarkers: bool(),
	shareSubagentContext: bool(),
};
export const CommsValues = obj(COMMS_FIELDS);

/** Comms settings values (see `CommsValues`). */
export type CommsValues = Static<typeof CommsValues>;

const { idleMinutes, taskBoundaryReminder, ...shared } = RECOMMENDED_NOTES;
/** What new settings start with, and what “Use recommended” goes back to. */
export const RECOMMENDED: CommsValues = {
	...shared,
	idleRolloverMinutes: idleMinutes,
	taskBoundaryReminderTokens: taskBoundaryReminder,
};

/** Partial update to comms settings values. */
export const CommsChange = obj({
	taskBoundaryReminderTokens: opt(int({ min: 0 })),
	idleRolloverMinutes: opt(int({ min: 0 })),
	rolloverTail: opt(RolloverTailMode),
	newWindowRequests: opt(NewWindowRequests),
	normalCompaction: opt(bool()),
	taskCompletionRollover: opt(bool()),
	rankedHistorySearch: opt(bool()),
	noteSaveMarkers: opt(bool()),
	shareSubagentContext: opt(bool()),
});

/** Partial update to comms settings values (see `CommsChange`). */
export type CommsChange = Static<typeof CommsChange>;

/** Comms settings thing kind (`howaboua.comms.settings`), overridable per workspace/session. */
export const CommsSettingsKind = commsPlugin.thing("settings", {
	implements: AgentTools,
	version: 3,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: {
		disabled: CommsDisabled,
		...COMMS_FIELDS,
	},
	methods: {
		switchTool: method(obj({ tool: CommsSwitch, on: bool() }), CommsDisabled),
		configure: method(CommsChange, CommsValues),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: [
				"disabled",
				"taskBoundaryReminderTokens",
				"idleRolloverMinutes",
				"rolloverTail",
				"newWindowRequests",
				"normalCompaction",
				"taskCompletionRollover",
				"rankedHistorySearch",
				"noteSaveMarkers",
				"shareSubagentContext",
			],
			atLeast: viewer,
		},
		use: {
			label: messages.message("tickUse"),
			for: "agents",
			gives: ["read"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "switchTool", "configure"],
			atLeast: { people: editor, agents: admin },
		},
	},
	input: obj({
		disabled: opt(CommsDisabled),
		taskBoundaryReminderTokens: opt(int({ min: 0 })),
		idleRolloverMinutes: opt(int({ min: 0 })),
		rolloverTail: opt(RolloverTailMode),
		newWindowRequests: opt(NewWindowRequests),
		normalCompaction: opt(bool()),
		taskCompletionRollover: opt(bool()),
		rankedHistorySearch: opt(bool()),
		noteSaveMarkers: opt(bool()),
		shareSubagentContext: opt(bool()),
	}),
	seed: { name: "Comms", input: {} },
});

/** A comms settings thing's id. */
export type CommsSettingsId = IdOf<typeof CommsSettingsKind>;

/** A comms settings thing's id schema. */
export const CommsSettingsId = str<CommsSettingsId>();

/** Summary of a saved virtual note. */
export const NoteSummary = obj({
	path: str(),
	bytes: int({ min: 0 }),
	lines: int({ min: 0 }),
	createdAt: int({ min: 0 }),
	updatedAt: int({ min: 0 }),
});

/** Summary of a saved virtual note (see `NoteSummary`). */
export type NoteSummary = Static<typeof NoteSummary>;

/** Full saved virtual note. */
export const NoteDetail = obj({
	path: str(),
	text: str(),
	bytes: int({ min: 0 }),
	lines: int({ min: 0 }),
	createdAt: int({ min: 0 }),
	updatedAt: int({ min: 0 }),
});

/** Full saved virtual note (see `NoteDetail`). */
export type NoteDetail = Static<typeof NoteDetail>;

/** Swarm reference pointing to a post sequence or member name. */
export const SwarmRefSchema = obj({
	seq: opt(int({ min: 1 })),
	member: opt(str()),
});

/** Swarm member status. */
export const SwarmMemberStatusSchema = oneOf(
	"working",
	"waiting",
	"idle",
	"blocked",
	"done",
	"killed",
);

/** Swarm member status (see `SwarmMemberStatusSchema`). */
export type SwarmMemberStatus = Static<typeof SwarmMemberStatusSchema>;

/** Swarm workstream state. */
export const SwarmWorkstreamStateSchema = oneOf(
	"queued",
	"active",
	"blocked",
	"review",
	"done",
	"failed",
);

/** Swarm workstream state (see `SwarmWorkstreamStateSchema`). */
export type SwarmWorkstreamState = Static<typeof SwarmWorkstreamStateSchema>;

/** Swarm attention kind. */
export const SwarmAttentionKindSchema = oneOf(
	"decision",
	"failure",
	"review",
	"stuck",
	"quota",
	"error",
	"fyi",
);

/** Swarm attention kind (see `SwarmAttentionKindSchema`). */
export type SwarmAttentionKind = Static<typeof SwarmAttentionKindSchema>;

/** Swarm attention severity. */
export const SwarmAttentionSeveritySchema = oneOf("high", "med", "low");

/** Swarm attention severity (see `SwarmAttentionSeveritySchema`). */
export type SwarmAttentionSeverity = Static<
	typeof SwarmAttentionSeveritySchema
>;

/** Swarm member snapshot. */
export const SwarmSnapshotMemberSchema = obj({
	conversation: ConversationKey,
	agentName: str(),
	name: str(),
	role: str(),
	model: opt(str()),
	task: opt(str()),
	status: SwarmMemberStatusSchema,
	activity: opt(str()),
	joinedAt: int({ min: 0 }),
	updatedAt: int({ min: 0 }),
	postCount: int({ min: 0 }),
	lastPostSeq: union([int({ min: 1 }), nul()]),
	lastPostAt: union([str(), nul()]),
});

/** Swarm member snapshot (see `SwarmSnapshotMemberSchema`). */
export type SwarmSnapshotMember = Static<typeof SwarmSnapshotMemberSchema>;

/** Swarm board post snapshot. */
export const SwarmSnapshotPostSchema = obj({
	seq: int({ min: 1 }),
	messageId: str(),
	channel: str(),
	threadId: str(),
	author: str(),
	createdAt: str(),
	text: str(),
	mentions: arr(str()),
	all: bool(),
});

/** Swarm board post snapshot (see `SwarmSnapshotPostSchema`). */
export type SwarmSnapshotPost = Static<typeof SwarmSnapshotPostSchema>;

/** Swarm mention graph edge. */
export const SwarmMentionEdgeSchema = obj({
	from: str(),
	to: str(),
	count: int({ min: 1 }),
	viaAll: bool(),
});

/** Swarm mention graph edge (see `SwarmMentionEdgeSchema`). */
export type SwarmMentionEdge = Static<typeof SwarmMentionEdgeSchema>;

/** Swarm overview state. */
export const SwarmOverviewSchema = obj({
	goal: opt(obj({ title: str(), line: str() })),
	phase: opt(
		obj({ label: str(), index: int({ min: 1 }), total: int({ min: 1 }) }),
	),
	headline: opt(str()),
	threads: arr(
		obj({
			id: str(),
			title: str(),
			goal: str(),
			now: opt(str()),
			workstreams: arr(str()),
			attention: arr(str()),
		}),
	),
	workstreams: arr(
		obj({
			id: str(),
			title: str(),
			owners: arr(str()),
			state: SwarmWorkstreamStateSchema,
			note: opt(str()),
			progress: opt(obj({ done: int({ min: 0 }), total: int({ min: 1 }) })),
			refs: arr(SwarmRefSchema),
		}),
	),
	attention: arr(
		obj({
			id: str(),
			kind: SwarmAttentionKindSchema,
			severity: SwarmAttentionSeveritySchema,
			title: str(),
			why: opt(str()),
			refs: arr(SwarmRefSchema),
		}),
	),
	milestones: arr(obj({ id: str(), text: str(), refs: arr(SwarmRefSchema) })),
	risks: arr(obj({ id: str(), text: str(), refs: arr(SwarmRefSchema) })),
	updatedAt: int({ min: 0 }),
});

/** Swarm overview state (see `SwarmOverviewSchema`). */
export type SwarmOverview = Static<typeof SwarmOverviewSchema>;

/** Full immutable snapshot for the Swarm viewer. */
export const SwarmSnapshotSchema = obj({
	swarm: obj({
		boardId: str(),
		threadId: str(),
		title: str(),
		task: str(),
		active: bool(),
		startedAt: int({ min: 0 }),
		endedAt: opt(int({ min: 0 })),
	}),
	overview: SwarmOverviewSchema,
	members: arr(SwarmSnapshotMemberSchema),
	posts: arr(SwarmSnapshotPostSchema),
	edges: arr(SwarmMentionEdgeSchema),
});

/** Full immutable snapshot for the Swarm viewer (see `SwarmSnapshotSchema`). */
export type SwarmSnapshot = Static<typeof SwarmSnapshotSchema>;

const BoardAuthor = obj({
	name: str(),
	conversation: opt(ConversationKey),
	person: bool(),
});
const BoardSnapshotSchema = obj({
	channels: arr(obj({ name: str(), following: bool() })),
	threads: arr(
		obj({
			id: str(),
			channel: str(),
			preview: str(),
			participants: arr(str()),
			lastAt: str(),
			replies: int(),
			unread: int(),
			following: bool(),
			status: oneOf("open", "completed", "abandoned"),
		}),
	),
	posts: arr(
		obj({
			seq: int(),
			author: BoardAuthor,
			mine: bool(),
			at: str(),
			text: str(),
			summary: bool(),
		}),
	),
});
export type BoardSnapshot = Static<typeof BoardSnapshotSchema>;
const BoardTarget = union([
	obj({ channel: str({ min: 1, max: 128 }) }),
	obj({ thread: str({ min: 1, max: 64 }) }),
]);

/** Worker-served remote for Comms panes. */
export const CommsSession = commsPlugin.remote("session", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {
		revision: whileFollowed(int({ min: 0 })),
		swarmActive: whileFollowed(bool()),
	},
	methods: {
		listNotes: method(obj({ conversation: ConversationKey }), arr(NoteSummary)),
		savedAnswerTime: method(
			obj({ conversation: ConversationKey }),
			union([int(), nul()]),
		),
		boardSnapshot: method(
			obj({ thread: opt(str({ max: 64 })) }),
			BoardSnapshotSchema,
		),
		boardSeen: method(
			obj({ thread: str({ max: 64 }), seq: int({ min: 1 }) }),
			bool(),
		),
		followBoard: method(obj({ target: BoardTarget, enabled: bool() }), bool()),
		publishBoard: method(
			obj({ target: BoardTarget, text: str({ min: 1, max: 65536 }) }),
			obj({ thread: str() }),
		),
		changeBoardStatus: method(
			obj({
				thread: str({ max: 64 }),
				status: oneOf("open", "completed", "abandoned"),
				text: str({ max: 65536 }),
			}),
			obj({ thread: str() }),
		),
		readNote: method(
			obj({ conversation: ConversationKey, path: str({ min: 1 }) }),
			union([NoteDetail, nul()]),
		),
		writeNote: method(
			obj({
				conversation: ConversationKey,
				path: str({ min: 1 }),
				text: str(),
			}),
			NoteSummary,
		),
		deleteNote: method(
			obj({ conversation: ConversationKey, path: str({ min: 1 }) }),
			obj({ deleted: bool() }),
		),
		swarmSnapshot: method(
			obj({ conversation: ConversationKey }),
			union([SwarmSnapshotSchema, nul()]),
		),
		startSwarm: method(
			obj({
				conversation: ConversationKey,
				title: str({ min: 1, max: 120 }),
				task: str({ min: 1, max: 4000 }),
			}),
			SwarmSnapshotSchema,
		),
		stopSwarm: method(
			obj({ conversation: ConversationKey }),
			obj({ stopped: bool() }),
		),
		postBoard: method(
			obj({
				conversation: ConversationKey,
				text: str({ min: 1, max: 65_536 }),
			}),
			obj({ seq: int({ min: 1 }), messageId: str() }),
		),
	},
	ticks: {
		configure: { gives: ["changeBoardStatus"] },
		read: {
			gives: [
				"revision",
				"swarmActive",
				"listNotes",
				"savedAnswerTime",
				"boardSnapshot",
				"boardSeen",
				"readNote",
				"swarmSnapshot",
			],
		},
		send: {
			gives: [
				"read",
				"writeNote",
				"deleteNote",
				"startSwarm",
				"stopSwarm",
				"postBoard",
				"followBoard",
				"publishBoard",
			],
		},
	},
});

/** Validated result for a board post from UI. */
export const BoardPostResult = obj({ seq: int({ min: 1 }), messageId: str() });
/** Lit helper export for consumers checking swarm stop result. */
export const StoppedResult = obj({ stopped: union([lit(true), lit(false)]) });
