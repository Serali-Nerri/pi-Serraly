import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	agentPath,
	type BoardParams,
	boardHelp,
	parseBoardRequest,
} from "../contract.js";
import {
	binding,
	boardAliases,
	type BoardBinding,
	members,
} from "../identity.js";
import type { BoardAdapter } from "../integration.js";
import type { BoardEnvelope } from "../protocol.js";
import type { BoardSummarizer } from "../summarizer.js";
import { BoardExternalNotices } from "./external-notices.js";
import type { BoardTurns } from "./turns.js";

type Notice = Extract<BoardEnvelope, { operation: "board-notify" }>["notice"];

type SwarmEvent = {
	thread: string;
	post?: {
		id: string;
		author: string;
		text: string;
		at: number;
		notify: string[];
	};
	ended?: true;
};

class BoardSwarm {
	private readonly listeners = new Set<(event: SwarmEvent) => void>();
	private readonly participants = new Set<string>();
	private root: string | undefined;
	private task: string | undefined;
	refresh(own?: BoardBinding) {
		const root =
			own?.enabled && !own.upstream && own.sessionId === own.rootSessionId
				? own.agentName
				: undefined;
		if (root !== this.root) this.stop();
		this.root = root;
	}
	get thread() {
		return this.task;
	}
	start(thread: string) {
		if (!this.root) throw new Error("Swarm requires a native Board owner");
		this.stop();
		this.participants.add(this.root);
		this.task = thread;
	}
	join(thread: string, agent: string) {
		if (thread === this.task) this.participants.add(agent);
	}
	subscribe(listener: (event: SwarmEvent) => void) {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}
	private emit(event: SwarmEvent) {
		for (const listener of this.listeners) {
			try {
				listener(event);
			} catch {
				// Observers cannot interrupt committed Board delivery.
			}
		}
	}
	committed(notice: Notice, params: BoardParams) {
		if (notice.thread_id !== this.task || !this.root) return;
		const root = this.root;
		const post = {
			id: notice.message_id,
			author: notice.author,
			text: params.text ?? "",
			// Archive timestamps are minute-only; use live commit time for the swarm.
			at: Date.now(),
			notify: [
				...new Set(params.notify?.map((ref) => (ref === "/root" ? root : ref))),
			],
		};
		if (params.action === "reply") this.emit({ thread: this.task, post });
		else if (params.action === "status" && params.status !== "open")
			this.end(post);
	}
	stop() {
		this.end();
	}
	private end(post?: SwarmEvent["post"]) {
		const thread = this.task;
		this.task = undefined;
		this.participants.clear();
		if (thread) this.emit({ thread, ...(post && { post }), ended: true });
	}
	canWake(notice: Notice, target: string, notify: readonly string[]) {
		return (
			this.task === notice.thread_id &&
			this.participants.has(notice.author) &&
			this.participants.has(target) &&
			(notify.includes(target) ||
				(target === this.root && notify.includes("/root")))
		);
	}
}

/** Owner execution begins at membership validation; archive commit precedes delivery. */
export class BoardOwner {
	readonly swarm = new BoardSwarm();
	private readonly getTurns: () => BoardTurns;
	private readonly getSummarizer: () => BoardSummarizer;
	private readonly adapter: () => BoardAdapter;
	private readonly external: BoardExternalNotices;
	private readonly notify: (
		ctx: ExtensionContext,
		request: BoardEnvelope,
		signal?: AbortSignal,
	) => Promise<unknown>;
	constructor(
		turns: () => BoardTurns,
		summarizer: () => BoardSummarizer,
		adapter: () => BoardAdapter,
		notify: (
			ctx: ExtensionContext,
			request: BoardEnvelope,
			signal?: AbortSignal,
		) => Promise<unknown>,
	) {
		this.getTurns = turns;
		this.getSummarizer = summarizer;
		this.adapter = adapter;
		this.notify = notify;
		this.external = new BoardExternalNotices(
			() => this.getTurns().active.size > 0,
			(ctx, notice, recipients, signal) => {
				const own = binding(ctx);
				const turns = this.getTurns();
				const active = new Map(turns.active);
				if (!active.has(own.agentName) && recipients.includes(own.agentName))
					turns.deliverIdleExternal(ctx, notice);
				return this.dispatchNotice(
					ctx,
					own,
					members(ctx),
					active,
					notice,
					recipients,
					signal,
				);
			},
		);
	}
	refreshExternal(ctx: ExtensionContext) {
		const own = binding(ctx);
		if (!own.enabled || own.upstream || own.sessionId !== own.rootSessionId)
			return this.external.stop();
		return this.external.refresh(
			ctx,
			own,
			members(ctx).map((member) => member.agentName),
			boardAliases(ctx),
		);
	}
	stopExternal() {
		return this.external.stop();
	}
	async execute(
		ctx: ExtensionContext,
		request: BoardEnvelope,
	): Promise<unknown> {
		const own = binding(ctx);
		if (!("caller" in request)) throw new Error("Invalid board owner request");
		const directory = members(ctx);
		const caller = directory.find(
			(member) =>
				member.sessionId === request.caller.sessionId &&
				member.agentName === request.caller.agentName,
		);
		if (
			!caller ||
			request.caller.boardId !== own.boardId ||
			request.caller.databasePath !== own.databasePath
		)
			throw new Error("Caller not bound to this board");
		if (
			request.operation === "board-unregister" ||
			request.operation === "board-register"
		) {
			const result = await this.adapter().commitDirectory(
				own,
				directory,
				caller,
				request,
			);
			await this.refreshExternal(ctx);
			return result;
		}
		if (request.operation === "board-active") {
			if (own.enabled) this.getTurns().register(caller, request);
			return true;
		}
		if (request.operation === "board-catchup")
			return own.enabled
				? (
						await import("@howaboua/agent-comms-core/pi")
					).readPiSubscribedUpdates(caller, request.seen, boardAliases(ctx))
				: [];
		if (request.operation !== "board-call")
			throw new Error("Invalid board owner operation");
		const params = parseBoardRequest(request.params);
		if (params.action === undefined)
			return { ...boardHelp, enabled: own.enabled };
		if (!own.enabled)
			throw new Error("Board is off; the user can enable it with /board on");
		const prepared: BoardParams =
			params.author === undefined
				? params
				: {
						...params,
						author: agentPath(params.author, caller.agentName),
					};
		const active = new Map(this.getTurns().active);
		const { executePiBoard } = await import("@howaboua/agent-comms-core/pi");
		const result = await executePiBoard(
			caller,
			directory.map((member) => member.agentName),
			prepared,
			request.requestId,
			boardAliases(ctx, params.board),
		);
		if (
			params.action === "post" &&
			"value" in result &&
			result.value &&
			typeof result.value === "object" &&
			"channel_created" in result.value &&
			result.value.channel_created === true
		)
			await this.refreshExternal(ctx);
		if ("notice" in result && result.notice) {
			// Replayed mutations have no notice: never start or cancel twice for a retry.
			this.swarm.committed(result.notice, params);
			if (params.action === "status") {
				if (params.status === "open")
					this.getSummarizer().cancel(own.boardId, result.notice.thread_id);
				else {
					this.getSummarizer().start(
						ctx,
						own,
						result.notice.thread_id,
						result.notice.message_id,
					);
				}
			}
			await this.dispatchNotice(
				ctx,
				own,
				directory,
				active,
				result.notice,
				result.recipients,
				undefined,
				params.action === "reply" ? params.notify : undefined,
			);
		}
		return result.value;
	}

	private async dispatchNotice(
		ctx: ExtensionContext,
		own: BoardBinding,
		directory: BoardBinding[],
		active: BoardTurns["active"],
		notice: Notice,
		recipients: readonly string[],
		signal?: AbortSignal,
		notify?: readonly string[],
	) {
		for (let start = 0; start < recipients.length; start += 16) {
			if (signal?.aborted) return;
			await Promise.all(
				recipients.slice(start, start + 16).map(async (target) => {
					let turn = active.get(target);
					if (!turn) {
						if (!notify || !this.swarm.canWake(notice, target, notify)) return;
						// An idle participant may have started a turn during an earlier batch.
						turn = this.getTurns().active.get(target);
					}
					const route: string[] = [];
					let member = directory.find((entry) => entry.agentName === target);
					if (!member) return;
					const sessionId = member.sessionId;
					while (
						member &&
						member.sessionId !== own.sessionId &&
						route.length < directory.length
					) {
						route.unshift(member.sessionId);
						member = directory.find(
							(entry) => entry.sessionId === member?.parentSessionId,
						);
					}
					if (member?.sessionId !== own.sessionId) return;
					try {
						await this.notify(
							ctx,
							{
								operation: "board-notify",
								boardId: own.boardId,
								target,
								route,
								sessionId,
								turnId: turn?.turnId ?? null,
								notice,
							},
							signal
								? AbortSignal.any([signal, AbortSignal.timeout(750)])
								: AbortSignal.timeout(750),
						);
					} catch {
						/* Committed posts succeed even when a running turn stops accepting. */
					}
				}),
			);
		}
	}
}
