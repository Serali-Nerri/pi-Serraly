import {
	forbidden,
	invalid,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	defineDocFamily,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import {
	BoardIndex,
	type BoardIndexValue,
	PostText,
	ThreadStates,
	textKey,
	publishBoardPost,
	notifySubscribers,
} from "./board-engine.ts";
import type { BoardSnapshot } from "../contract.ts";

const ReadThrough = defineDocFamily<{ threads: Record<string, number> }, null>({
	kind: "howaboua.board.read-through",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({ threads: {} }),
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
});

export function reader(principal: PiRoamPrincipal | undefined) {
	if (principal?.kind !== "person")
		throw forbidden("Only people can use the Board pane");
	return { author: "person:" + principal.person, personName: principal.name };
}

function indexOf(tx: Tx, id: string) {
	return tx.doc(BoardIndex, id, { channels: [], posts: [], subscriptions: [] });
}

type Post = BoardIndexValue["posts"][number];

export async function snapshot(
	tx: Tx,
	id: string,
	who: string,
	agents: ReadonlyMap<string, ConversationId>,
	thread?: string,
): Promise<BoardSnapshot> {
	const index = await indexOf(tx, id);
	const states = await tx.doc(ThreadStates, id, null);
	const seen = await tx.doc(ReadThrough, who, null);
	const active = Array.from(agents, ([name, key]) => ({
		name,
		conversation: conversationKey(key),
	}));
	const names = new Map(active.map((a) => ["/" + a.conversation, a]));
	function author(p: Post) {
		const agent = names.get(p.author);
		if (agent) return { ...agent, person: false };
		return {
			name: p.personName ?? p.author,
			person: p.author === "user" || p.author.startsWith("person:"),
		};
	}
	const following = new Set(
		index.subscriptions
			.filter((s) => s.agent === who && s.enabled)
			.map((s) => s.target),
	);
	const channels = index.channels.map((c) => ({
		name: c.name,
		following: following.has("channel:" + c.name),
	}));
	const threads = new Map<string, BoardSnapshot["threads"][number]>();
	const posts: BoardSnapshot["posts"] = [];
	for (const p of index.posts) {
		if (thread !== undefined && p.thread_id !== thread) continue;
		const root = p.thread_id === p.message_id;
		const selected = p.thread_id === thread;
		const state = states.threads[p.thread_id];
		const body =
			root || selected
				? (await tx.doc(PostText, textKey(id, p.message_id), null)).text
				: "";
		if (root)
			threads.set(p.thread_id, {
				id: p.thread_id,
				channel: p.channel_name,
				preview: body.slice(0, 200),
				participants: [],
				lastAt: p.created_at,
				replies: 0,
				unread: 0,
				following: following.has("thread:" + p.thread_id),
				status: state?.status ?? "open",
			});
		const row = threads.get(p.thread_id);
		if (row) {
			const name = author(p).name;
			if (!row.participants.includes(name)) row.participants.push(name);
			row.lastAt = p.created_at;
			if (!root) row.replies++;
			if (p.author !== who && p.seq > (seen.threads[p.thread_id] ?? 0))
				row.unread++;
		}
		if (selected)
			posts.push({
				seq: p.seq,
				author: author(p),
				mine: p.author === who,
				at: p.created_at,
				text: body,
				summary:
					state?.status !== "open" && state?.status_message_id === p.message_id,
			});
	}
	return {
		channels,
		threads: [...threads.values()]
			.reverse()
			.sort((a, b) => b.lastAt.localeCompare(a.lastAt)),
		posts,
	};
}

export async function markSeen(
	tx: Tx,
	id: string,
	who: string,
	thread: string,
	seq: number,
) {
	const index = await indexOf(tx, id);
	if (index.posts[seq - 1]?.thread_id !== thread)
		throw invalid("args", "Post not found");
	const seen = await tx.doc(ReadThrough, who, null);
	if ((seen.threads[thread] ?? 0) >= seq) return false;
	seen.threads[thread] = seq;
	return true;
}

type Target = { thread: string } | { channel: string };
export async function follow(
	tx: Tx,
	id: string,
	who: string,
	target: Target,
	enabled: boolean,
) {
	const index = await indexOf(tx, id);
	const found =
		"thread" in target
			? index.posts.some((p) => p.thread_id === target.thread)
			: index.channels.some((c) => c.name === target.channel);
	if (!found) throw invalid("args", "Subscription target not found");
	const key =
		"thread" in target
			? "thread:" + target.thread
			: "channel:" + target.channel;
	const sub = index.subscriptions.find(
		(s) => s.target === key && s.agent === who,
	);
	if (sub) sub.enabled = enabled;
	else index.subscriptions.push({ agent: who, target: key, enabled });
	return enabled;
}

export async function publish(
	tx: Tx,
	boardId: string,
	main: ConversationId | undefined,
	person: ReturnType<typeof reader>,
	target: Target,
	text: string,
	agents: ReadonlyMap<string, ConversationId>,
	status?: BoardSnapshot["threads"][number]["status"],
) {
	if (main === undefined) throw invalid("args", "Session unavailable");
	const channel = "channel" in target ? target.channel.trim() : "general";
	if (!channel || (!text.trim() && status !== "open"))
		throw invalid("args", "Missing channel or message");
	if ("thread" in target) {
		const index = await indexOf(tx, boardId);
		if (!index.posts.some((p) => p.thread_id === target.thread))
			throw invalid("args", "Thread not found");
		if (status) {
			const current =
				(await tx.doc(ThreadStates, boardId, null)).threads[target.thread]
					?.status ?? "open";
			if ((current === "open") === (status === "open"))
				throw invalid("args", "Thread status changed");
		}
	}
	const post = await publishBoardPost(tx, {
		boardId,
		rootConversationId: main,
		...("thread" in target ? { threadId: target.thread } : { channel }),
		...person,
		...(status ? { status } : {}),
		text: text.trim() || "Status: open",
	});
	await notifySubscribers(tx, boardId, post, agents);
	return { thread: post.threadId };
}
