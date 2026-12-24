// Discussion board engine for howaboua.comms: session-scoped channels/threads, passive non-swarm notices,
// and idle-checked wake on active /swarm threads only.

import {
	agentTool,
	arr,
	bool,
	checkValue,
	type Context,
	type JsonValue,
	obj,
	oneOf,
	opt,
	str,
	unknown,
} from "@earendil-works/pi-roam/v1";
import {
	type Conversation,
	ConversationBusy,
	type ConversationId,
	defineDoc,
	defineDocFamily,
	GenerationTask,
	type Harness,
	hook,
	LiveDoc,
	type SubmissionId,
	section,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import {
	defineTool,
	type HarnessTool,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { CommsSettingsKind } from "../contract.ts";
import {
	BoardNoticeEntry,
	type BoardNoticePost,
	BoardWakeEntry,
} from "../notices.ts";
import {
	allActionHelp,
	BOARD_CONTRACT,
	BOARD_LIST_KINDS,
	requireAction,
} from "../shared/agent-comms-core/actions.ts";
import {
	type InputAuthor,
	inputDraft,
} from "@earendil-works/pi-roam/v1/harness";
import {
	BROWSE_PAGE_LIMIT,
	browsePage,
	jsonBytes,
	pageCursor,
	type PageCursor,
	READ_BYTES,
	textPageEnd,
} from "../paging.ts";
import { jsonResult } from "../result.ts";
import {
	assertReplyAllowed,
	postSubscription,
	requireSubscriptionTarget,
	validateChannel,
	validatePostText,
	THREAD_STATUSES,
	type ThreadStatus,
} from "../shared/agent-comms-core/board-rules.ts";
import { minuteTimestamp } from "../shared/agent-comms-core/timestamps.ts";
import { BOARD_TOPICS, communicationGuidance } from "../shared/routing.ts";
import { ACTION_HELP, BOARD_DESCRIPTION } from "../shared/tool-copy.ts";

/** Code Mode tool name for `board`. */
export const BOARD_TOOL = agentTool(CommsSettingsKind.name, "board");

/** Metadata record for a session board. */
type BoardRecord = {
	board_id: string;
	root_conversation_id: ConversationId;
	created_at: string;
	last_activity_at: string;
	channel_count: number;
	message_count: number;
};

/** Metadata for a channel on a board. */
type ChannelRecord = {
	name: string;
	name_search: string;
	created_at: string;
	author: string;
};

/** Index metadata for a single board post. */
type PostIndex = {
	personName?: string;
	seq: number;
	message_id: string;
	channel_name: string;
	thread_id: string;
	author: string;
	created_at: string;
};

type Agents = ReadonlyMap<string, ConversationId>;

/** A name `notify` accepts. Numeric paths always address the stored conversation, never a namesake. */
const addressable = (name: string) =>
	name.length <= NOTIFY_TARGET_LIMIT && !/^\/\d+$/.test(name);

/** The person's subscription key is private. Agents go by the name notify takes. */
function publicAuthor(post: PostIndex, agents: Agents) {
	if (post.personName !== undefined) return "user:" + post.personName;
	for (const [name, id] of agents)
		if (post.author === `/${id}` && addressable(name)) return name;
	return post.author;
}

/** Per-board index document value. */
export type BoardIndexValue = {
	channels: ChannelRecord[];
	posts: PostIndex[];
	subscriptions: { target: string; agent: string; enabled: boolean }[];
};

/** Session-wide catalog of boards. */
const BoardCatalog = defineDoc<{ boards: BoardRecord[] }>({
	kind: "howaboua.agents.board.catalog",
	version: 1,
	scope: "session",
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
	initial: () => ({ boards: [] }),
});

/** Per-board index storing channels, post metadata, and subscriptions. */
export const BoardIndex = defineDocFamily<
	BoardIndexValue,
	BoardIndexValue | null
>({
	kind: "howaboua.agents.board.index",
	version: 1,
	scope: "session",
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
	family: true,
	initial: (seed) => {
		if (seed === null) throw new Error("Missing board index");
		return seed;
	},
});

/** Full text of a single board post, keyed by `<boardId>:<messageId>`. */
export const PostText = defineDocFamily<
	{ text: string; body_search: string },
	{ text: string; body_search: string } | null
>({
	kind: "howaboua.agents.board.post-text",
	version: 1,
	scope: "session",
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
	family: true,
	initial: (seed) => {
		if (seed === null) throw new Error("Missing board post text");
		return seed;
	},
});

/** Per-board thread status document. */
export const ThreadStates = defineDocFamily<
	{
		threads: Record<
			string,
			{ status: ThreadStatus; status_message_id: string }
		>;
	},
	null
>({
	kind: "howaboua.board.thread-states",
	version: 1,
	scope: "session",
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
	family: true,
	initial: () => ({ threads: {} }),
});

/** Passive per-conversation queue of unread board notices delivered on the next request. */
const BoardNotices = defineDoc<{
	pending: Record<
		string,
		{
			input: SubmissionId;
			content: string;
			boardId: string;
			messageId: string;
			post?: BoardNoticePost;
		}
	>;
}>({
	kind: "howaboua.agents.board.notices",
	version: 1,
	scope: "conversation",
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
	history: "latest",
	fork: "initial",
	initial: () => ({ pending: {} }),
});

/** Session-scoped member registry mapping agent paths to conversation IDs. */
const BoardMembers = defineDoc<{
	members: Record<
		string,
		{ conversationId: ConversationId; agentName: string }
	>;
}>({
	kind: "howaboua.agents.board.members",
	version: 1,
	scope: "session",
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
	initial: () => ({ members: {} }),
});

/** Default session board id derived from a session id. */
export function sessionBoardId(sessionId: string): string {
	return `session-${sessionId}`;
}

/** Post text lookup key in `PostText`. */
export function textKey(boardId: string, messageId: string): string {
	return `${boardId}:${messageId}`;
}

/** Ensures `BoardCatalog` and `BoardIndex` exist for `boardId`. */
async function ensureBoard(
	tx: Tx,
	boardId: string,
	rootConversationId: ConversationId,
	nowIso: string,
): Promise<{ board: BoardRecord; index: BoardIndexValue }> {
	const catalog = await tx.doc(BoardCatalog);
	const board = catalog.boards.find((b) => b.board_id === boardId);
	if (!board) {
		const index = await tx.doc(BoardIndex, boardId, {
			channels: [],
			posts: [],
			subscriptions: [],
		});
		const created: BoardRecord = {
			board_id: boardId,
			root_conversation_id: rootConversationId,
			created_at: nowIso,
			last_activity_at: nowIso,
			channel_count: 0,
			message_count: 0,
		};
		catalog.boards.push(created);
		return { board: catalog.boards.at(-1)!, index };
	}
	const index = await tx.doc(BoardIndex, boardId, null);
	return { board, index };
}

/** Publishes a post or reply directly into the session board inside `tx`. */
export async function publishBoardPost(
	tx: Tx,
	input: {
		boardId: string;
		rootConversationId: ConversationId;
		channel?: string;
		threadId?: string;
		author: string;
		text: string;
		personName?: string;
		coordinator?: string;
		status?: ThreadStatus;
		notify?: readonly string[];
		now?: () => number;
	},
): Promise<{
	seq: number;
	messageId: string;
	threadId: string;
	recipients: string[];
	post: PostIndex;
	text: string;
}> {
	validatePostText(input.text, input.status);
	let channel = input.channel ?? "";
	if (!input.threadId) validateChannel(channel);
	const created = new Date((input.now ?? Date.now)()).toISOString();
	const { board, index } = await ensureBoard(
		tx,
		input.boardId,
		input.rootConversationId,
		created,
	);
	const id: string = crypto.randomUUID();
	const subscribers = input.coordinator
		? [input.author, input.coordinator]
		: [input.author];
	let root = id;
	if (input.threadId) {
		const target = resolveThreadRoot(index, input.threadId);
		channel = target.channel_name;
		root = target.thread_id;
		if (!input.status) {
			const states = await tx.doc(ThreadStates, input.boardId, null);
			assertReplyAllowed(
				states.threads[root]?.status ?? "open",
				channel,
				input.channel,
				true,
			);
		}
	} else if (!index.channels.some((c) => c.name === channel)) {
		index.channels.push({
			name: channel,
			name_search: channel.toLowerCase(),
			created_at: created,
			author: input.author,
		});
		for (const agent of subscribers)
			index.subscriptions.push({
				target: `channel:${channel}`,
				agent,
				enabled: true,
			});
	}
	const seq = index.posts.length + 1;
	await tx.doc(PostText, textKey(input.boardId, id), {
		text: input.text,
		body_search: input.text.toLowerCase(),
	});
	const post: PostIndex = {
		seq,
		message_id: id,
		channel_name: channel,
		thread_id: root,
		author: input.author,
		created_at: created,
		...(input.personName !== undefined ? { personName: input.personName } : {}),
	};
	index.posts.push(post);
	board.channel_count = index.channels.length;
	board.message_count = index.posts.length;
	board.last_activity_at = created;
	if (input.status) {
		const states = await tx.doc(ThreadStates, input.boardId, null);
		states.threads[root] = { status: input.status, status_message_id: id };
	}
	const subTarget = postSubscription(channel, root, id);
	const recipients = new Set<string>(input.notify ?? []);
	for (const sub of index.subscriptions) {
		if (sub.target === subTarget && sub.enabled) recipients.add(sub.agent);
	}
	recipients.delete(input.author);
	for (const agent of subscribers) {
		const target = `thread:${root}`;
		if (
			!index.subscriptions.some((s) => s.target === target && s.agent === agent)
		)
			index.subscriptions.push({ target, agent, enabled: true });
	}
	return {
		seq,
		messageId: id,
		threadId: root,
		recipients: [...recipients],
		post,
		text: input.text,
	};
}

function resolveThreadRoot(index: BoardIndexValue, prefix: string): PostIndex {
	const needle = prefix.trim().toLowerCase();
	if (!needle) throw new Error("A thread ID is required");
	const matches = index.posts.filter((p) =>
		p.message_id.toLowerCase().startsWith(needle),
	);
	const first = matches[0];
	if (!first) throw new Error(`Thread not found: ${prefix}`);
	if (matches.some((post) => post.thread_id !== first.thread_id)) {
		throw new Error(`Ambiguous thread prefix: ${prefix}. Use a longer ID.`);
	}
	const root = index.posts.find((p) => p.message_id === first.thread_id);
	return root ?? first;
}

/** Registers a conversation as a board member for passive notice delivery / swarm wakes. */
export async function registerBoardMember(
	tx: Tx,
	conversationId: ConversationId,
	agentName: string,
): Promise<void> {
	const registry = await tx.doc(BoardMembers);
	registry.members[agentName] = { conversationId, agentName };
}

export function createBoardSection(notes: boolean) {
	return section("board", () =>
		[
			communicationGuidance(notes, true),
			"Read relevant threads. Include thread ID in assignments. " +
				BOARD_TOPICS,
		].join("\n"),
	);
}

/** Keep previews run-bound. Later runs get unread thread references, not stale steering. */
export function createBoardNoticeHook(
	getConversation: (
		id: ConversationId,
		context: Context,
	) => Promise<Conversation | undefined>,
) {
	return hook(GenerationTask, {
		async beforeRequest(request, api, context) {
			const conv = await getConversation(api.conversationId, context);
			if (!conv) return;
			const message = await conv.commit(async (tx) => {
				const live = await tx.doc(LiveDoc, api.conversationId);
				const input = live.run?.inputs[0];
				if (!input) return;
				const notices = await tx.doc(BoardNotices, api.conversationId);
				const entries = Object.entries(notices.pending);
				if (entries.length === 0) return;
				const kept: string[] = [];
				const posts: BoardNoticePost[] = [];
				const unread = new Map<string, Set<string>>();
				for (const [key, notice] of entries) {
					if (notice.input === input) {
						kept.push(notice.content);
						if (notice.post) posts.push(notice.post);
					} else {
						const ids = unread.get(notice.boardId) ?? new Set<string>();
						ids.add(notice.messageId);
						unread.set(notice.boardId, ids);
					}
					delete notices.pending[key];
				}
				for (const [boardId, ids] of unread) {
					const index = await tx.doc(BoardIndex, boardId, null);
					const threads = new Set<string>();
					for (const post of index.posts) {
						if (ids.has(post.message_id)) threads.add(post.thread_id);
					}
					if (threads.size)
						kept.push(
							"Unread Board updates→read task-relevant threads: " +
								[...threads].join(", "),
						);
				}
				if (kept.length === 0) return;
				const notice = {
					role: "user" as const,
					content: kept.join("\n"),
					timestamp: Date.now(),
				};
				await tx.appendEntry(BoardNoticeEntry, api.conversationId, {
					data: { posts },
					model: [notice],
				});
				return notice;
			}, context);
			if (message) return { messages: [...request.messages, message] };
		},
	});
}

/** Only agent replies may use the returned idle recipients for explicit swarm wakes. */
export async function notifySubscribers(
	tx: Tx,
	boardId: string,
	post: Awaited<ReturnType<typeof publishBoardPost>>,
	agents: Agents,
	sender?: ConversationId,
) {
	const members = (await tx.doc(BoardMembers)).members;
	const idle = new Map<string, ConversationId>();
	for (const recipient of post.recipients) {
		const member = Object.hasOwn(members, recipient)
			? members[recipient]
			: undefined;
		if (!member || member.conversationId === sender) continue;
		const input = (await tx.doc(LiveDoc, member.conversationId)).run?.inputs[0];
		if (input === undefined) {
			idle.set(recipient, member.conversationId);
			continue;
		}
		const notices = await tx.doc(BoardNotices, member.conversationId);
		notices.pending["board:" + post.messageId] = {
			input,
			...boardNotice(post, agents),
			boardId,
			messageId: post.messageId,
		};
	}
	return idle;
}

/** What an agent is told of a post, and what a person sees of that notice. */
function boardNotice(
	{ post, text }: Awaited<ReturnType<typeof publishBoardPost>>,
	agents: Agents,
) {
	const author = publicAuthor(post, agents);
	const { text_preview, truncated } = preview(text, 150);
	return {
		content: `Board post ${JSON.stringify({
			message_id: post.message_id,
			channel_name: post.channel_name,
			author,
			thread_id: post.thread_id,
			text_preview,
			truncated,
		})}`,
		post: { author, channel: post.channel_name, preview: text_preview },
	};
}

function preview(text: string, chars: number) {
	const points = Array.from(text);
	return {
		text_preview: points.slice(0, chars).join(""),
		truncated: points.length > chars,
	};
}

const NOTIFY_TARGET_LIMIT = 128;
const PREVIEW_CHARS = 300;
const OVERVIEW_CHANNELS = 30;
const BoardParameters = obj({
	action: opt(
		oneOf(
			"list",
			"read",
			"search",
			"post",
			"reply",
			"status",
			"subscribe",
			"unsubscribe",
		),
	),
	of: opt(oneOf(...BOARD_LIST_KINDS)),
	channel: opt(str({ max: 128 })),
	full: opt(bool()),
	thread: opt(str({ max: 64 })),
	text: opt(str({ max: 65_536 })),
	query: opt(str({ max: 500 })),
	author: opt(str({ max: 200 })),
	status: opt(oneOf(...THREAD_STATUSES)),
	notify: opt(arr(str({ max: NOTIFY_TARGET_LIMIT }))),
	cursor: opt(str({ min: 1, max: 64 })),
});

async function readThreadPage(
	tx: Tx,
	boardId: string,
	posts: PostIndex[],
	metadata: { thread_id: string; channel_name: string; status: ThreadStatus },
	cursor: PageCursor,
	agents: Agents,
) {
	const out: Record<string, JsonValue>[] = [];
	const page = { ...metadata, results: out };
	let remaining =
		READ_BYTES -
		jsonBytes({
			...page,
			...cursor.page(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
		});
	const start =
		cursor.position === undefined
			? 0
			: posts.findIndex((p) => p.seq === cursor.position);
	if (start < 0) throw new Error("Invalid or stale Board read cursor");
	for (const p of posts.slice(start)) {
		const { text } = await tx.doc(
			PostText,
			textKey(boardId, p.message_id),
			null,
		);
		const offset = out.length ? 0 : cursor.offset;
		if (offset && offset >= text.length)
			throw new Error("Invalid Board read cursor");
		const post = {
			message_id: p.message_id,
			author: publicAuthor(p, agents),
			created_at: minuteTimestamp(p.created_at),
			text: text.slice(offset),
		};
		const size = jsonBytes(post) + (out.length ? 1 : 0);
		if (size > remaining) {
			// Keep whole posts together unless one cannot fit even on an empty page.
			if (out.length) return { ...page, ...cursor.page(p.seq) };
			const available = remaining - jsonBytes({ ...post, text: "" });
			const end = textPageEnd(text, offset, available);
			if (end <= offset) throw new Error("Post metadata exceeds page budget");
			out.push({ ...post, text: text.slice(offset, end) });
			return { ...page, ...cursor.page(p.seq, end) };
		}
		remaining -= size;
		out.push(post);
	}
	return { ...page, ...cursor.page() };
}

/** Pin the append-only post boundary in the cursor offset for activity-sorted lists. */
function activityPage(index: BoardIndexValue, cursor: PageCursor) {
	const end = cursor.offset || index.posts.length;
	return {
		// Map.groupBy preserves first encounter order, so group from newest to oldest.
		posts: index.posts.slice(0, end).reverse(),
		page: { ...cursor, page: (next?: number) => cursor.page(next, end) },
	};
}

async function boardTargets(
	tx: Tx,
	agents: ReadonlyMap<string, ConversationId>,
) {
	const { members } = await tx.doc(BoardMembers);
	const targets = new Set(Object.keys(members));
	const aliases = new Map<string, string>();
	for (const [name, id] of agents) {
		const path = `/${id}`;
		if (!members[path]) await registerBoardMember(tx, id, path);
		if (addressable(name)) {
			aliases.set(name, path);
			targets.delete(path);
			targets.add(name);
		} else targets.add(path);
	}
	return {
		list: () => [...targets].sort(),
		resolve(recipient: string) {
			const path = aliases.get(recipient) ?? recipient;
			if (!Object.hasOwn(members, path))
				throw new Error(
					`Unknown Board agent: ${recipient}. Use list(of="agents") for notify targets`,
				);
			return path;
		},
	};
}

/** Creates the `board` tool with passive non-swarm notices and swarm-only explicit `notify` wakes. */
export function createBoardTool(options: {
	boardId: () => string;
	main: () => ConversationId | undefined;
	agents: ReadonlyMap<string, ConversationId>;
	coordinator: (
		tx: Tx,
		boardId: string,
		threadId: string,
	) => Promise<ConversationId | undefined>;
	getHarness: () => Harness | undefined;
	participants: (
		tx: Tx,
		boardId: string,
		threadId: string,
		joining?: ConversationId,
	) => Promise<Set<ConversationId>>;
	/** Who a woken member is told is writing. */
	author: (id: ConversationId) => InputAuthor;
	onChange: () => void;
	now?: () => number;
}): HarnessTool {
	const now = options.now ?? Date.now;
	return defineTool({
		name: BOARD_TOOL,
		description: `${BOARD_DESCRIPTION}. Passive notifications outside active /swarm threads. ${ACTION_HELP}`,
		parameters: BoardParameters,
		structuredOutputSchema: unknown(),
		replay: "unsafe",
		executionMode: "sequential",
		execute: async (args, api, context) => {
			if (checkValue(BoardParameters, args) !== undefined)
				throw new Error("Invalid Board arguments. {}→actions+args");
			const boardId = options.boardId();
			// A post into a named thread can only mean a reply.
			const action = requireAction(
				"board",
				BOARD_CONTRACT,
				args.action === "post" &&
					args.thread !== undefined &&
					args.channel === undefined
					? { ...args, action: "reply" }
					: args,
			);
			if (!action)
				return jsonResult({
					actions: allActionHelp(BOARD_CONTRACT),
					rules: {
						list: "No args→channels + recent threads. channel filters threads. of=agents→notify targets",
						post: "New thread. Auto-create channel, auto-subscribe to replies. Existing thread→reply",
						read: "Whole posts, oldest first. Closed summary→full=true for originals. has_more→pass next_cursor. Join text by message_id",
						status:
							"Main, or active swarm coordinator on its task thread. completed|abandoned→nonblank text as summary. Closed→reopen before reply",
						subscriptions:
							"channel→new threads. thread→replies. notify wakes idle agents only on active /swarm threads",
					},
				});
			const cursor = pageCursor(
				[
					"board",
					boardId,
					action,
					args.of,
					args.channel,
					args.thread,
					args.full,
					args.query,
					args.author,
				],
				args.cursor,
			);
			// Keep listing order stable across pages even when a reply bumps an older thread.
			const start = (cursor.position ?? 1) - 1;
			const listingPosition = (_: JsonValue, index: number) =>
				start + index + 1;
			const agentName = `/${api.conversationId}`;
			const wakeTargets: {
				conversationId: ConversationId;
				messageId: string;
				threadId: string;
				notice: ReturnType<typeof boardNotice>;
				requestId: string;
			}[] = [];
			const value = await api.commit(
				async (tx): Promise<Record<string, JsonValue>> => {
					await registerBoardMember(tx, api.conversationId, agentName);
					let notify: string[] = [];
					const listing = action === "list" ? args.of : undefined;
					if (listing === "agents" || args.notify?.length) {
						const targets = await boardTargets(tx, options.agents);
						notify = args.notify?.map(targets.resolve) ?? [];
						if (listing === "agents")
							return browsePage(
								targets.list().slice(start),
								cursor,
								"results",
								listingPosition,
							);
					}
					const catalog = await tx.doc(BoardCatalog);
					const hasBoard = catalog.boards.some((b) => b.board_id === boardId);
					switch (action) {
						case "list": {
							const overview =
								args.of === undefined &&
								args.channel === undefined &&
								args.query === undefined &&
								args.cursor === undefined;
							if (!hasBoard)
								return {
									...(overview
										? { channels: [], threads: [] }
										: { results: [] }),
									...cursor.page(),
								};
							const index = await tx.doc(BoardIndex, boardId, null);
							const { posts, page } = activityPage(index, cursor);
							const needle = args.query?.trim().toLowerCase() ?? "";
							const byChannel = [
								...Map.groupBy(posts, (post) => post.channel_name),
							];
							if (args.of === "channels") {
								const channels = byChannel
									.filter(([name]) => name.toLowerCase().includes(needle))
									.slice(start, start + BROWSE_PAGE_LIMIT + 1)
									.map(([channel_name, group]) => ({
										channel_name,
										created_at: minuteTimestamp(group.at(-1)!.created_at),
										created_by: publicAuthor(group.at(-1)!, options.agents),
										message_count: group.length,
									}));
								return browsePage(channels, page, "results", listingPosition);
							}
							if (
								args.channel !== undefined &&
								!index.channels.some((c) => c.name === args.channel)
							)
								throw new Error("Board channel not found");
							const states = await tx.doc(ThreadStates, boardId, null);
							const threads: Record<string, JsonValue>[] = [];
							let found = 0;
							for (const [thread_id, thread] of Map.groupBy(
								args.channel
									? posts.filter((p) => p.channel_name === args.channel)
									: posts,
								(post) => post.thread_id,
							)) {
								const state = states.threads[thread_id];
								const closed =
									state && state.status !== "open"
										? thread.find(
												(p) => p.message_id === state.status_message_id,
											)
										: undefined;
								const lead = closed ?? thread.at(-1)!;
								const text = async (post: PostIndex) =>
									(
										await tx.doc(
											PostText,
											textKey(boardId, post.message_id),
											null,
										)
									).text;
								const body = await text(lead);
								if (needle && !body.toLowerCase().includes(needle)) continue;
								if (found++ < start) continue;
								const latest = thread[0]!;
								threads.push({
									thread_id,
									channel_name: lead.channel_name,
									status: state?.status ?? "open",
									[closed ? "summary" : "root_post"]: {
										author: publicAuthor(lead, options.agents),
										...preview(body, PREVIEW_CHARS),
									},
									reply_count: thread.length - 1,
									last_activity_at: minuteTimestamp(latest.created_at),
									...(closed || thread.length === 1
										? {}
										: {
												latest_reply: {
													author: publicAuthor(latest, options.agents),
													...preview(await text(latest), PREVIEW_CHARS),
												},
											}),
								});
								if (threads.length > BROWSE_PAGE_LIMIT) break;
							}
							return browsePage(
								threads,
								page,
								overview ? "threads" : "results",
								listingPosition,
								overview
									? {
											channels: byChannel
												.slice(0, OVERVIEW_CHANNELS)
												.map(([channel, group]) => ({
													channel,
													messages: group.length,
													last_activity_at: minuteTimestamp(
														group[0]!.created_at,
													),
												})),
										}
									: {},
							);
						}
						case "read": {
							if (!hasBoard) throw new Error("Board has no posts yet");
							const index = await tx.doc(BoardIndex, boardId, null);
							const root = resolveThreadRoot(index, args.thread!);
							const state = (await tx.doc(ThreadStates, boardId, null)).threads[
								root.thread_id
							];
							const posts = index.posts
								.filter((p) => p.thread_id === root.thread_id)
								.filter(
									(p) =>
										args.full ||
										!state ||
										state.status === "open" ||
										p.message_id === state.status_message_id,
								)
								.sort((a, b) => a.seq - b.seq);
							return readThreadPage(
								tx,
								boardId,
								posts,
								{
									thread_id: root.thread_id,
									channel_name: root.channel_name,
									status: state?.status ?? "open",
								},
								cursor,
								options.agents,
							);
						}
						case "search": {
							if (!hasBoard) return { results: [], ...cursor.page() };
							const index = await tx.doc(BoardIndex, boardId, null);
							const needle = args.query?.trim().toLowerCase() ?? "";

							const states = await tx.doc(ThreadStates, boardId, null);
							const author = args.author?.trim().toLowerCase();
							const results: Record<string, JsonValue>[] = [];
							const positions: number[] = [];
							for (const p of [...index.posts].sort((a, b) => b.seq - a.seq)) {
								if (cursor.position !== undefined && p.seq > cursor.position)
									continue;
								if (args.channel && p.channel_name !== args.channel) continue;
								if (
									author &&
									publicAuthor(p, options.agents).toLowerCase() !== author
								)
									continue;
								const state = states.threads[p.thread_id];
								if (
									!args.full &&
									state &&
									state.status !== "open" &&
									p.message_id !== state.status_message_id
								)
									continue;
								const body = await tx.doc(
									PostText,
									textKey(boardId, p.message_id),
									null,
								);
								if (needle && !body.body_search.includes(needle)) continue;
								positions.push(p.seq);
								results.push({
									message_id: p.message_id,
									thread_id: p.thread_id,
									channel_name: p.channel_name,
									author: publicAuthor(p, options.agents),
									created_at: minuteTimestamp(p.created_at),
									...preview(body.text, PREVIEW_CHARS),
								});
								if (results.length > BROWSE_PAGE_LIMIT) break;
							}
							return browsePage(
								results,
								cursor,
								"results",
								(_, at) => positions[at]!,
							);
						}
						case "post":
						case "status":
						case "reply": {
							const status = action === "status" ? args.status : undefined;
							if (action === "status") {
								if (options.main() !== api.conversationId) {
									const root =
										hasBoard && args.thread
											? resolveThreadRoot(
													await tx.doc(BoardIndex, boardId, null),
													args.thread,
												)
											: undefined;
									if (
										!root ||
										(await options.coordinator(tx, boardId, root.thread_id)) !==
											api.conversationId
									)
										throw new Error(
											"Only main or the active swarm coordinator on its task thread may change status",
										);
								}
							}
							if (!args.text?.trim() && status !== "open")
								throw new Error(
									action === "status"
										? "Closing a thread requires nonblank text"
										: `${action} requires nonblank text`,
								);
							const published = await publishBoardPost(tx, {
								boardId,
								rootConversationId: api.conversationId,
								...(args.channel !== undefined
									? { channel: args.channel }
									: {}),
								...(args.thread ? { threadId: args.thread } : {}),
								author: agentName,
								text: args.text?.trim() || "Status: open",
								...(status ? { status } : {}),
								notify,
								now,
							});
							// Passive notices for busy recipients; active /swarm wake ONLY on explicit notify in swarm threads.
							const explicit = new Set(notify);
							const participants =
								action === "reply"
									? await options.participants(
											tx,
											boardId,
											published.threadId,
											api.conversationId,
										)
									: undefined;
							const requestId = `board:${published.messageId}`;
							const notice = boardNotice(published, options.agents);
							const idle = await notifySubscribers(
								tx,
								boardId,
								published,
								options.agents,
								api.conversationId,
							);
							for (const [recipient, conversationId] of idle) {
								if (
									participants?.has(api.conversationId) &&
									participants.has(conversationId) &&
									explicit.has(recipient)
								) {
									wakeTargets.push({
										conversationId,
										messageId: published.messageId,
										threadId: published.threadId,
										notice,
										requestId: `${requestId}:wake:${conversationId}`,
									});
								}
							}
							return {
								message_id: published.messageId,
								thread_id: published.threadId,
								channel_name: published.post.channel_name,
								...(status ? { status } : {}),
								...(notify.length ? { waking: wakeTargets.length } : {}),
							};
						}
						case "subscribe":
						case "unsubscribe": {
							if (!hasBoard) throw new Error("Board has no posts yet");
							requireSubscriptionTarget(args.channel, args.thread);
							const index = await tx.doc(BoardIndex, boardId, null);
							const target = args.thread
								? `thread:${resolveThreadRoot(index, args.thread).thread_id}`
								: `channel:${args.channel}`;
							const enabled = args.action === "subscribe";
							const existing = index.subscriptions.find(
								(s) => s.target === target && s.agent === agentName,
							);
							if (
								!args.thread &&
								!index.channels.some((c) => c.name === args.channel)
							)
								throw new Error("Board channel not found");
							if (existing) existing.enabled = enabled;
							else
								index.subscriptions.push({ target, agent: agentName, enabled });
							return { target, enabled };
						}
					}
				},
				context,
			);

			// Recheck LiveDoc right before submitting wakes so we never double-wake a run that just started.
			const harness = options.getHarness();
			if (harness && wakeTargets.length > 0) {
				for (const target of wakeTargets) {
					const shouldWake = await harness.commit(async (tx) => {
						const participants = await options.participants(
							tx,
							boardId,
							target.threadId,
						);
						if (
							!participants.has(api.conversationId) ||
							!participants.has(target.conversationId)
						)
							return false;
						const live = await tx.doc(LiveDoc, target.conversationId);
						if (live.run?.inputs[0] !== undefined) {
							const notices = await tx.doc(BoardNotices, target.conversationId);
							notices.pending[target.requestId] = {
								input: live.run.inputs[0],
								...target.notice,
								boardId,
								messageId: target.messageId,
							};
							return false;
						}
						return true;
					}, context);
					if (!shouldWake) continue;
					const conv = await harness.conversation(
						target.conversationId,
						context,
					);
					if (!conv) continue;
					try {
						await conv.submit(
							{
								...inputDraft(
									options.author(api.conversationId),
									target.notice.content,
									[],
									{
										kind: BoardWakeEntry.kind,
										data: { posts: [target.notice.post] },
									},
								),
								whenBusy: "reject",
								requestId: target.requestId,
							},
							context,
						);
					} catch (error) {
						if (!(error instanceof ConversationBusy)) throw error;
					}
				}
				harness.resume();
			}

			if (
				args.action === "post" ||
				args.action === "reply" ||
				args.action === "status"
			) {
				options.onChange();
			}
			return jsonResult(value);
		},
	});
}
