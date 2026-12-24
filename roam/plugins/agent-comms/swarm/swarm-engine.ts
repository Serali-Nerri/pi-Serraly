// Swarm engine for howaboua.comms: Durable-native SwarmDoc, snapshot builder, /swarm activation hook,
// and swarm-only `swarm_state` tool (never exposed outside active /swarm sessions).

import {
	agentTool,
	arr,
	bool,
	type Context,
	checkValue,
	int,
	type JsonValue,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	unknown,
} from "@earendil-works/pi-roam/v1";
import {
	conversationKey,
	INPUT_ENTRY,
	inputAuthor,
	saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import {
	type Conversation,
	type ConversationId,
	type EntryId,
	LiveDoc,
	defineDoc,
	GenerationTask,
	type Harness,
	hook,
	section,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import {
	defineTool,
	type HarnessTool,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	BoardIndex,
	PostText,
	publishBoardPost,
	registerBoardMember,
	sessionBoardId,
	textKey,
} from "../board/board-engine.ts";
import { reader } from "../board/board-view.ts";
import {
	CommsSettingsKind,
	type SwarmAttentionKind,
	type SwarmAttentionSeverity,
	type SwarmMemberStatus,
	type SwarmMentionEdge,
	type SwarmOverview,
	type SwarmSnapshot,
	type SwarmSnapshotMember,
	type SwarmSnapshotPost,
	type SwarmWorkstreamState,
} from "../contract.ts";

/** Reference pointing to a board post sequence or member name. */
type SwarmRef = { seq?: number; member?: string };

/** Stored swarm member record. */
type SwarmMemberRecord = {
	conversationId: ConversationId;
	agentName: string;
	name: string;
	role: string;
	model?: string;
	task?: string;
	status: SwarmMemberStatus;
	activity?: string;
	joinedAt: number;
	updatedAt: number;
};

/** Stored swarm record. */
export type SwarmRecord = {
	commandEntry?: EntryId;
	boardId: string;
	threadId: string;
	title: string;
	task: string;
	active: boolean;
	coordinatorConversationId: ConversationId;
	startedAt: number;
	endedAt?: number;
	members: Record<string, SwarmMemberRecord>;
	overview: SwarmOverview;
};

/** Session-scoped swarm store. */
export const SwarmDoc = defineDoc<{ swarms: Record<string, SwarmRecord> }>({
	kind: "howaboua.comms.swarm",
	version: 1,
	scope: "session",
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
	initial: () => ({ swarms: {} }),
});

/** Guidance injected ONLY when `/swarm` is active. */
const SWARM_GUIDANCE = [
	"Swarm mode active",
	"swarm_state: Update Swarm viewer. Group Overview threads by outcome, never by agent",
	"board: Coordinate decisions, handoffs and blockers on active swarm thread. Explicit notify wakes idle members. Only when action required",
].join("\n\n");

const ATTENTION_RANK: Record<SwarmAttentionKind, number> = {
	decision: 0,
	failure: 1,
	review: 2,
	stuck: 3,
	quota: 4,
	error: 5,
	fyi: 6,
};

const SEVERITY_RANK: Record<SwarmAttentionSeverity, number> = {
	high: 0,
	med: 1,
	low: 2,
};

const STATUS_RANK: Record<SwarmMemberStatus, number> = {
	working: 0,
	blocked: 1,
	waiting: 2,
	idle: 3,
	done: 4,
	killed: 5,
};

/** Starts (or replaces) the active swarm on a session board inside `tx`. */
export async function startSwarmInTx(
	tx: Tx,
	input: {
		boardId: string;
		person: ReturnType<typeof reader>;
		conversationId: ConversationId;
		title: string;
		task: string;
		now?: () => number;
	},
): Promise<SwarmRecord> {
	const clock = input.now ?? Date.now;
	const at = clock();
	const agentName = `/${input.conversationId}`;
	await registerBoardMember(tx, input.conversationId, agentName);
	const published = await publishBoardPost(tx, {
		boardId: input.boardId,
		rootConversationId: input.conversationId,
		channel: "swarm",
		...input.person,
		coordinator: agentName,
		text: input.task.trim() || input.title.trim() || "Swarm started.",
		now: clock,
	});
	const store = await tx.doc(SwarmDoc);
	const title = input.title.trim() || "Swarm";
	const record: SwarmRecord = {
		boardId: input.boardId,
		threadId: published.threadId.toLowerCase(),
		title,
		task: input.task,
		active: true,
		coordinatorConversationId: input.conversationId,
		startedAt: at,
		members: {
			[agentName]: {
				conversationId: input.conversationId,
				agentName,
				name: "lead",
				role: "coordinator",
				task: input.task,
				status: "working",
				joinedAt: at,
				updatedAt: at,
			},
		},
		overview: {
			goal: { title, line: "Coordinating swarm work" },
			threads: [],
			workstreams: [],
			attention: [],
			milestones: [],
			risks: [],
			updatedAt: at,
		},
	};
	store.swarms[input.boardId] = record;
	return store.swarms[input.boardId]!;
}

/** Stops the active swarm for `boardId`. */
export async function stopSwarmInTx(
	tx: Tx,
	boardId: string,
	now: () => number = Date.now,
): Promise<boolean> {
	const store = await tx.doc(SwarmDoc);
	const swarm = store.swarms[boardId];
	if (!swarm || !swarm.active) return false;
	swarm.active = false;
	swarm.endedAt = now();
	return true;
}

type Agents = ReadonlyMap<string, ConversationId>;

async function participate(
	tx: Tx,
	swarm: SwarmRecord,
	id: ConversationId,
	agents: Agents,
	at: number,
) {
	const agentName = `/${id}`;
	const name = [...agents].find(([, agent]) => agent === id)?.[0];
	if (!name || name === "main" || swarm.members[agentName]) return false;
	await registerBoardMember(tx, id, agentName);
	swarm.members[agentName] = {
		conversationId: id,
		agentName,
		name,
		role: "worker",
		status: "working",
		joinedAt: at,
		updatedAt: at,
	};
	return true;
}

/** Participation is explicit; a Board subscription alone never grants wake access. */
export async function swarmParticipants(
	tx: Tx,
	boardId: string,
	threadId: string,
	agents: Agents,
	joining?: ConversationId,
): Promise<Set<ConversationId>> {
	const store = await tx.doc(SwarmDoc);
	const swarm = store.swarms[boardId];
	if (!swarm?.active || swarm.threadId !== threadId) return new Set();
	if (joining !== undefined)
		await participate(tx, swarm, joining, agents, Date.now());
	const active = new Set(agents.values());
	// A top-level branch can lead a swarm from its pane without being main.
	// An archived subagent is task-owned and must not regain wake access.
	if (agents.has("main") && !active.has(swarm.coordinatorConversationId)) {
		const coordinator = await tx.conversation(swarm.coordinatorConversationId);
		if (coordinator && !coordinator.owner) active.add(coordinator.id);
	}
	return new Set(
		Object.values(swarm.members)
			.filter((m) => active.has(m.conversationId) && m.status !== "killed")
			.map((m) => m.conversationId),
	);
}

/** Checks whether any swarm in the session is currently active. */
export async function hasActiveSwarm(
	harness: Harness,
	context: Context,
): Promise<boolean> {
	return harness.commit(async (tx) => {
		const store = await tx.doc(SwarmDoc);
		return Object.values(store.swarms).some((s) => s.active);
	}, context);
}

/** Finds the active swarm that `conversationId` belongs to. */
async function activeSwarmForConversation(
	tx: Tx,
	conversationId: ConversationId,
): Promise<
	| { swarm: SwarmRecord; member: SwarmMemberRecord; isCoordinator: boolean }
	| undefined
> {
	const store = await tx.doc(SwarmDoc);
	for (const swarm of Object.values(store.swarms)) {
		if (!swarm.active) continue;
		const direct = Object.values(swarm.members).find(
			(m) => m.conversationId === conversationId,
		);
		if (swarm.coordinatorConversationId === conversationId) {
			const member =
				direct ??
				Object.values(swarm.members).find((m) => m.role === "coordinator");
			if (member) return { swarm, member, isCoordinator: true };
		}
		if (direct)
			return {
				swarm,
				member: direct,
				isCoordinator: direct.role === "coordinator",
			};
	}
	return undefined;
}

/** Nested document drafts expire when commit settles, including arrays in the overview. */
function copyOverview(overview: SwarmOverview): SwarmOverview {
	return JSON.parse(JSON.stringify(overview)) as SwarmOverview;
}

/** Builds an immutable `SwarmSnapshot` for the Swarm viewer pane. */
export async function readSwarmSnapshot(
	harness: Harness,
	boardId: string,
	context: Context,
): Promise<SwarmSnapshot | null> {
	return harness.commit(async (tx) => {
		const store = await tx.doc(SwarmDoc);
		const swarm = store.swarms[boardId];
		if (!swarm) return null;

		const rawMembers = Object.values(swarm.members);
		const memberNames = rawMembers.map((m) => m.name);
		const agentToMember = new Map<string, SwarmMemberRecord>();
		for (const member of rawMembers)
			agentToMember.set(member.agentName, member);

		const index = await tx.doc(BoardIndex, boardId, {
			channels: [],
			posts: [],
			subscriptions: [],
		});
		const ordered = [...index.posts]
			.filter((p) => p.thread_id === swarm.threadId)
			.sort(
				(a, b) => a.created_at.localeCompare(b.created_at) || a.seq - b.seq,
			);

		const posts: SwarmSnapshotPost[] = [];
		const stats = new Map<
			string,
			{ count: number; lastSeq: number; lastAt: string }
		>();
		const edgeMap = new Map<string, SwarmMentionEdge>();

		for (const post of ordered) {
			const body = await tx.doc(PostText, textKey(boardId, post.message_id), {
				text: "",
				body_search: "",
			});
			const text = body.text;
			const fromName =
				agentToMember.get(post.author)?.name ??
				(post.personName ? "@" + post.personName : post.author);
			const { mentions, all } = extractMentions(text, memberNames);
			const directTargets = mentions.filter((name) => name !== fromName);

			const stat = stats.get(fromName);
			if (!stat)
				stats.set(fromName, {
					count: 1,
					lastSeq: post.seq,
					lastAt: post.created_at,
				});
			else {
				stat.count++;
				if (post.seq >= stat.lastSeq) {
					stat.lastSeq = post.seq;
					stat.lastAt = post.created_at;
				}
			}

			for (const to of directTargets) {
				const key = `d:${fromName}->${to}`;
				const existing = edgeMap.get(key);
				if (existing) existing.count++;
				else edgeMap.set(key, { from: fromName, to, count: 1, viaAll: false });
			}
			if (all) {
				for (const member of rawMembers) {
					if (
						member.name === fromName ||
						member.role === "narrator" ||
						member.role === "monitor"
					)
						continue;
					if (directTargets.includes(member.name)) continue;
					const key = `a:${fromName}->${member.name}`;
					const existing = edgeMap.get(key);
					if (existing) existing.count++;
					else
						edgeMap.set(key, {
							from: fromName,
							to: member.name,
							count: 1,
							viaAll: true,
						});
				}
			}

			posts.push({
				seq: post.seq,
				messageId: post.message_id,
				channel: post.channel_name,
				threadId: post.thread_id,
				author: fromName,
				createdAt: post.created_at,
				text,
				mentions: directTargets,
				all,
			});
		}

		const members: SwarmSnapshotMember[] = rawMembers
			.map((m) => {
				const stat = stats.get(m.name);
				return {
					conversation: conversationKey(m.conversationId),
					agentName: m.agentName,
					name: m.name,
					role: m.role,
					...(m.model !== undefined ? { model: m.model } : {}),
					...(m.task !== undefined ? { task: m.task } : {}),
					status: m.status,
					...(m.activity !== undefined ? { activity: m.activity } : {}),
					joinedAt: m.joinedAt,
					updatedAt: m.updatedAt,
					postCount: stat?.count ?? 0,
					lastPostSeq: stat?.lastSeq ?? null,
					lastPostAt: stat?.lastAt ?? null,
				};
			})
			.sort((a, b) => {
				const diff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
				if (diff !== 0) return diff;
				if (a.role === "coordinator" && b.role !== "coordinator") return -1;
				if (b.role === "coordinator" && a.role !== "coordinator") return 1;
				return a.name.localeCompare(b.name);
			});

		const overview = copyOverview(swarm.overview);
		return {
			swarm: {
				boardId: swarm.boardId,
				threadId: swarm.threadId,
				title: swarm.title,
				task: swarm.task,
				active: swarm.active,
				startedAt: swarm.startedAt,
				...(swarm.endedAt !== undefined ? { endedAt: swarm.endedAt } : {}),
			},
			overview: {
				...overview,
				attention: overview.attention.sort(
					(a, b) =>
						ATTENTION_RANK[a.kind] - ATTENTION_RANK[b.kind] ||
						SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
				),
			},
			members,
			posts,
			edges: [...edgeMap.values()].sort(
				(a, b) => b.count - a.count || a.from.localeCompare(b.from),
			),
		};
	}, context);
}

const RefParam = obj({
	seq: opt(int({ min: 1 })),
	member: opt(str({ min: 1 })),
});
const WorkstreamStateParam = oneOf(
	"queued",
	"active",
	"blocked",
	"review",
	"done",
	"failed",
);
const WorkstreamParam = obj({
	id: str({ pattern: "^[a-z0-9-]{1,40}$" }),
	title: str({ min: 1, max: 160 }),
	owners: arr(str({ min: 1 }), { max: 32 }),
	state: WorkstreamStateParam,
	note: opt(str({ max: 400 })),
	progress: opt(obj({ done: int({ min: 0 }), total: int({ min: 1 }) })),
	refs: opt(arr(RefParam, { max: 32 })),
});
const AttentionKindParam = oneOf(
	"decision",
	"failure",
	"review",
	"stuck",
	"quota",
	"error",
	"fyi",
);
const AttentionSeverityParam = oneOf("high", "med", "low");
const AttentionParam = obj({
	id: str({ pattern: "^[a-z0-9-]{1,40}$" }),
	kind: AttentionKindParam,
	severity: AttentionSeverityParam,
	title: str({ min: 1, max: 200 }),
	why: opt(str({ max: 600 })),
	refs: opt(arr(RefParam, { max: 32 })),
	resolved: opt(bool()),
});
const ThreadGroupParam = obj({
	id: str({ pattern: "^[a-z0-9-]{1,40}$" }),
	title: str({ min: 1, max: 80 }),
	goal: str({ min: 1, max: 200 }),
	now: opt(str({ max: 200 })),
	workstreams: arr(str({ min: 1 }), { max: 64 }),
	attention: arr(str({ min: 1 }), { max: 64 }),
});
const NoteItemParam = obj({
	id: str({ pattern: "^[a-z0-9-]{1,40}$" }),
	text: str({ min: 1, max: 300 }),
	refs: opt(arr(RefParam, { max: 32 })),
});
const MemberStatusParam = oneOf(
	"working",
	"waiting",
	"idle",
	"blocked",
	"done",
	"killed",
);

const SwarmStateParameters = obj({
	action: oneOf(
		"read",
		"set_overview",
		"upsert_workstream",
		"upsert_attention",
		"set_member_status",
	),
	goal: opt(
		obj({ title: str({ min: 1, max: 120 }), line: str({ min: 1, max: 200 }) }),
	),
	phase: opt(
		obj({
			label: str({ min: 1, max: 60 }),
			index: int({ min: 1 }),
			total: int({ min: 1 }),
		}),
	),
	headline: opt(str({ max: 280 })),
	threads: opt(arr(ThreadGroupParam, { max: 12 })),
	workstreams: opt(arr(WorkstreamParam, { max: 64 })),
	attention: opt(arr(AttentionParam, { max: 64 })),
	milestones: opt(arr(NoteItemParam, { max: 64 })),
	risks: opt(arr(NoteItemParam, { max: 64 })),
	workstream: opt(WorkstreamParam),
	threadId: opt(str({ pattern: "^[a-z0-9-]{1,40}$" })),
	item: opt(AttentionParam),
	member: opt(str({ min: 1 })),
	status: opt(MemberStatusParam),
	activity: opt(str({ max: 200 })),
});

type SwarmStateArgs = Static<typeof SwarmStateParameters>;

function normRefs(
	refs?: readonly { seq?: number; member?: string }[],
): SwarmRef[] {
	return (refs ?? []).map((r) => ({
		...(r.seq !== undefined ? { seq: r.seq } : {}),
		...(r.member !== undefined ? { member: r.member } : {}),
	}));
}

function normWorkstream(w: NonNullable<SwarmStateArgs["workstream"]>) {
	return {
		id: w.id,
		title: w.title,
		owners: [...w.owners],
		state: w.state as SwarmWorkstreamState,
		...(w.note !== undefined ? { note: w.note } : {}),
		...(w.progress !== undefined
			? { progress: { done: w.progress.done, total: w.progress.total } }
			: {}),
		refs: normRefs(w.refs),
	};
}

function normAttention(a: NonNullable<SwarmStateArgs["item"]>) {
	return {
		id: a.id,
		kind: a.kind as SwarmAttentionKind,
		severity: a.severity as SwarmAttentionSeverity,
		title: a.title,
		...(a.why !== undefined ? { why: a.why } : {}),
		refs: normRefs(a.refs),
	};
}

/** Code Mode tool name for `swarm_state` (exposed ONLY when `/swarm` is active). */
const SWARM_STATE_TOOL = agentTool(CommsSettingsKind.name, "swarm_state");

/** Creates the swarm-only `swarm_state` tool. Attach ONLY when `swarmActive` is true. */
export function createSwarmStateTool(
	onChange: () => void,
	agents: Agents,
	now: () => number = Date.now,
): HarnessTool {
	return defineTool({
		name: SWARM_STATE_TOOL,
		description:
			"Read or update live Overview, outcome threads, workstreams, attention items, milestones, risks and member activity",
		parameters: SwarmStateParameters,
		structuredOutputSchema: unknown(),
		replay: "unsafe",
		executionMode: "sequential",
		execute: async (input, api, context) => {
			if (checkValue(SwarmStateParameters, input) !== undefined) {
				throw new Error("Invalid swarm_state arguments");
			}
			let joined = false;
			const result = await api.commit(
				async (tx): Promise<Record<string, JsonValue>> => {
					for (const swarm of Object.values((await tx.doc(SwarmDoc)).swarms)) {
						if (swarm.active)
							joined = await participate(
								tx,
								swarm,
								api.conversationId,
								agents,
								now(),
							);
					}
					const found = await activeSwarmForConversation(
						tx,
						api.conversationId,
					);
					if (!found)
						throw new Error("Swarm mode is not active for this conversation");
					const { swarm, member, isCoordinator } = found;
					const at = now();

					if (input.action === "read") {
						return {
							boardId: swarm.boardId,
							threadId: swarm.threadId,
							title: swarm.title,
							active: swarm.active,
							overview: copyOverview(swarm.overview),
							members: Object.values(swarm.members).map((m) => ({
								name: m.name,
								agentName: m.agentName,
								role: m.role,
								status: m.status,
								...(m.activity ? { activity: m.activity } : {}),
								...(m.model ? { model: m.model } : {}),
							})),
						};
					}

					if (input.action === "set_overview") {
						if (!isCoordinator)
							throw new Error(
								"Only the swarm coordinator can call set_overview",
							);
						if (input.goal !== undefined) swarm.overview.goal = input.goal;
						if (input.phase !== undefined) swarm.overview.phase = input.phase;
						if (input.headline !== undefined)
							swarm.overview.headline = input.headline;
						if (input.threads !== undefined) {
							swarm.overview.threads = input.threads.map((t) => ({
								id: t.id,
								title: t.title,
								goal: t.goal,
								...(t.now !== undefined ? { now: t.now } : {}),
								workstreams: [...t.workstreams],
								attention: [...t.attention],
							}));
						}
						if (input.workstreams !== undefined)
							swarm.overview.workstreams =
								input.workstreams.map(normWorkstream);
						if (input.attention !== undefined) {
							swarm.overview.attention = input.attention
								.filter((a) => !a.resolved)
								.map(normAttention);
						}
						if (input.milestones !== undefined) {
							swarm.overview.milestones = input.milestones.map((m) => ({
								id: m.id,
								text: m.text,
								refs: normRefs(m.refs),
							}));
						}
						if (input.risks !== undefined) {
							swarm.overview.risks = input.risks.map((r) => ({
								id: r.id,
								text: r.text,
								refs: normRefs(r.refs),
							}));
						}
						swarm.overview.updatedAt = at;
						return {
							ok: true,
							overview: copyOverview(swarm.overview),
						};
					}

					if (input.action === "upsert_workstream") {
						if (!input.workstream)
							throw new Error("upsert_workstream requires workstream");
						const next = normWorkstream(input.workstream);
						const idx = swarm.overview.workstreams.findIndex(
							(w) => w.id === next.id,
						);
						if (idx < 0) swarm.overview.workstreams.push(next);
						else swarm.overview.workstreams[idx] = next;
						if (input.threadId) {
							const group = swarm.overview.threads.find(
								(t) => t.id === input.threadId,
							);
							if (group && !group.workstreams.includes(next.id)) {
								for (const other of swarm.overview.threads) {
									if (other.id !== input.threadId) {
										other.workstreams = other.workstreams.filter(
											(id) => id !== next.id,
										);
									}
								}
								group.workstreams.push(next.id);
							}
						}
						swarm.overview.updatedAt = at;
						return { ok: true, workstream: next as unknown as JsonValue };
					}

					if (input.action === "upsert_attention") {
						if (!input.item) throw new Error("upsert_attention requires item");
						if (input.item.resolved) {
							swarm.overview.attention = swarm.overview.attention.filter(
								(a) => a.id !== input.item!.id,
							);
							for (const g of swarm.overview.threads) {
								g.attention = g.attention.filter((id) => id !== input.item!.id);
							}
							swarm.overview.updatedAt = at;
							return { ok: true, removed: input.item.id };
						}
						const next = normAttention(input.item);
						const idx = swarm.overview.attention.findIndex(
							(a) => a.id === next.id,
						);
						if (idx < 0) swarm.overview.attention.push(next);
						else swarm.overview.attention[idx] = next;
						if (input.threadId) {
							const group = swarm.overview.threads.find(
								(t) => t.id === input.threadId,
							);
							if (group && !group.attention.includes(next.id)) {
								for (const other of swarm.overview.threads) {
									if (other.id !== input.threadId) {
										other.attention = other.attention.filter(
											(id) => id !== next.id,
										);
									}
								}
								group.attention.push(next.id);
							}
						}
						swarm.overview.updatedAt = at;
						return { ok: true, item: next as unknown as JsonValue };
					}

					const target =
						input.member === undefined
							? member
							: Object.values(swarm.members).find(
									(m) =>
										m.name === input.member || m.agentName === input.member,
								);
					if (!target) throw new Error("Swarm member not found");
					if (!isCoordinator && target.conversationId !== api.conversationId) {
						throw new Error("Workers can only update their own swarm status");
					}
					if (input.status !== undefined) target.status = input.status;
					if (input.activity !== undefined) {
						if (input.activity === "") delete target.activity;
						else target.activity = input.activity;
					}
					target.updatedAt = at;
					return {
						ok: true,
						member: {
							name: target.name,
							status: target.status,
							...(target.activity ? { activity: target.activity } : {}),
						},
					};
				},
				context,
			);
			if (joined || input.action !== "read") onChange();
			return {
				output: [{ type: "text" as const, text: JSON.stringify(result) }],
				structuredOutput: result as JsonValue,
			};
		},
	});
}

/** Swarm guidance prompt section. Attach ONLY when `swarmActive` is true. */
export function createSwarmSection() {
	return section("swarm", () => SWARM_GUIDANCE);
}

/** Detects `/swarm` in the latest user entry and activates `SwarmDoc` automatically. */
export function createSwarmDetectHook(options: {
	sessionId: string;
	getConversation: (
		id: ConversationId,
		context: Context,
	) => Promise<Conversation | undefined>;
	onActivated: () => void;
	now?: () => number;
}) {
	const boardId = sessionBoardId(options.sessionId);
	return hook(GenerationTask, {
		async beforeRequest(_request, api, context) {
			const conv = await options.getConversation(api.conversationId, context);
			if (!conv) return;
			const activated = await conv.commit(async (tx) => {
				const first = (await tx.doc(LiveDoc, api.conversationId)).run?.first;
				if (first === undefined) return false;
				const user = await tx.entry(first);
				const author = inputAuthor(user);
				if (user?.kind !== INPUT_ENTRY || author?.kind !== "person")
					return false;
				const message = user.model?.find((item) => item.role === "user");
				if (!message || typeof message.content === "string") return false;
				const text = saidParts(message.content, user)
					.map((part) => (part.type === "text" ? part.text : ""))
					.join("\n");
				const match = /^\s*\/swarm(?:\s+([\s\S]*))?$/.exec(text);
				if (!match) return false;
				const store = await tx.doc(SwarmDoc);
				const previous = store.swarms[boardId];
				if (previous?.active || previous?.commandEntry === first) return false;
				const task = match[1]?.trim() || "Swarm session";
				const title = task.length > 60 ? `${task.slice(0, 57)}…` : task;
				const swarm = await startSwarmInTx(tx, {
					boardId,
					person: reader(author),
					conversationId: api.conversationId,
					title,
					task,
					...(options.now ? { now: options.now } : {}),
				});
				swarm.commandEntry = first;
				return true;
			}, context);
			if (activated) options.onActivated();
		},
	});
}

function extractMentions(
	text: string,
	memberNames: readonly string[],
): { mentions: string[]; all: boolean } {
	const nameMap = new Map<string, string>();
	for (const name of memberNames) nameMap.set(name.toLowerCase(), name);
	const found = new Set<string>();
	let all = false;
	const pattern = /(^|[^a-zA-Z0-9_/-])@([a-zA-Z0-9_-]+)/g;
	for (const match of text.matchAll(pattern)) {
		const token = match[2]?.toLowerCase();
		if (!token) continue;
		if (token === "all") {
			all = true;
			continue;
		}
		const resolved = nameMap.get(token);
		if (resolved) found.add(resolved);
	}
	return { mentions: [...found], all };
}
