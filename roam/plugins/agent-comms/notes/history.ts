import {
	agentTool,
	checkValue,
	int,
	obj,
	oneOf,
	opt,
	str,
	unknown,
	withCancel,
	type Context,
	type JsonValue,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SearchHistory } from "@earendil-works/pi-roam/v1/search";
import {
	chord,
	type ConversationId,
	type Cursor,
	type EntryId,
	type Message,
} from "@earendil-works/pi-roam/v1/worker";
import {
	defineTool,
	type HarnessTool,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { CommsSettingsKind } from "../contract.ts";
import {
	BROWSE_PAGE_LIMIT,
	READ_BYTES,
	browsePage,
	pageCursor,
	jsonBytes,
	textPageEnd,
} from "../paging.ts";
import { jsonResult } from "../result.ts";
import { callingTool } from "./calls.ts";
import {
	allActionHelp,
	requireAction,
} from "../shared/agent-comms-core/actions.ts";
import { ACTION_HELP, HISTORY_DESCRIPTION } from "../shared/tool-copy.ts";

const HISTORY_CONTRACT = {
	fields: {
		list: ["role", "tool_name", "agent", "before", "cursor"],
		read: ["item_id", "agent", "cursor"],
		search: ["query", "role", "tool_name", "agent", "before", "cursor"],
	},
	required: { read: ["item_id"], search: ["query"] },
	choices: { role: ["user", "assistant", "tool", "developer"] },
} as const;

const PREVIEW_CHARS = 1000;
const itemId = int({ min: 1, max: Number.MAX_SAFE_INTEGER });
const HistoryParameters = obj({
	action: opt(oneOf("list", "read", "search")),
	agent: opt(str({ min: 1, max: 200 })),
	item_id: opt(itemId),
	query: opt(str({ max: 500 })),
	role: opt(oneOf(...HISTORY_CONTRACT.choices.role)),
	tool_name: opt(str({ min: 1, max: 200 })),
	before: opt(itemId),
	cursor: opt(str({ min: 1, max: 64 })),
});

async function rankedSearch(
	id: ConversationId,
	query: string,
	before: EntryId,
	context: Context,
) {
	const bounded = withCancel(context);
	const timeout = new Error(
		"History search is unavailable. Use history list or read.",
	);
	const timer = setTimeout(() => bounded.cancel(timeout), 5000);
	try {
		return await chord(
			async (ctx) =>
				(await ctx.get(SearchHistory, {})).search(
					{
						conversation: conversationKey(id),
						query,
						before,
						limit: BROWSE_PAGE_LIMIT,
					},
					ctx,
				),
			bounded.context,
		);
	} finally {
		clearTimeout(timer);
	}
}
/** Code Mode tool name for `history`. */
export const HISTORY_TOOL = agentTool(CommsSettingsKind.name, "history");
/** Creates the `history` tool reading entries from this conversation. */
export function createHistoryTool(
	getRanked: () => boolean = () => false,
	sharedAgents: () => ReadonlyMap<string, ConversationId> | undefined = () =>
		undefined,
): HarnessTool {
	return defineTool({
		name: HISTORY_TOOL,
		description: `${HISTORY_DESCRIPTION}, including before compaction or handoff. ${ACTION_HELP}`,
		parameters: HistoryParameters,
		structuredOutputSchema: unknown(),
		replay: "safe",
		execute: async (args, api, context) => {
			if (checkValue(HistoryParameters, args) !== undefined)
				throw new Error("Invalid history arguments. {}→actions+args");
			const family = sharedAgents();
			const canShare =
				family && [...family.values()].includes(api.conversationId);
			const owner =
				args.agent === undefined
					? api.conversationId
					: canShare
						? family.get(args.agent)
						: undefined;
			if (owner === undefined) throw new Error("No such shared agent");
			const action = requireAction(
				"history",
				HISTORY_CONTRACT,
				args.action === undefined && args.query !== undefined
					? { ...args, action: "search" }
					: args,
			);
			if (!action)
				return jsonResult({
					actions: allActionHelp(HISTORY_CONTRACT),
					rules: {
						...(canShare
							? {
									agents: [...family.keys()],
									sharing: "agent→list, read or search peer conversation",
								}
							: {}),
						list: "Newest first. before→items older than that item_id",
						read: "Whole item. has_more→pass next_cursor",
						search: getRanked()
							? "Relevance-ranked messages from before this window, top 20. role or tool_name→literal search of everything, including tool calls and output"
							: "query alone→search. Literal, including tool calls and output",
					},
				});
			const query = action === "search" ? (args.query?.trim() ?? "") : "";
			const scope = [
				"history",
				owner,
				action,
				query,
				args.role,
				args.tool_name,
				args.item_id,
				args.before,
			];
			if (action === "search" && !query)
				throw new Error("search query must be nonblank");
			if (
				action === "search" &&
				getRanked() &&
				!args.role &&
				!args.tool_name &&
				owner === api.conversationId
			) {
				const bounds = await api.commit(async (tx) => {
					const before = (await tx.latestHeadMarker(owner))?.head;
					if (!before) return;
					const upper = Math.min(before, args.before ?? before);
					const inherited = (await tx.conversation(owner))?.parent?.at ?? 0;
					if (upper <= inherited + 1)
						return { before: upper as EntryId, through: 0 };
					const page = await tx.scanEntries(
						{
							conversationId: owner,
							order: "descending",
							minEntryId: (inherited + 1) as EntryId,
							maxEntryId: (upper - 1) as EntryId,
						},
						1,
					);
					return { before: upper as EntryId, through: page.items[0]?.id ?? 0 };
				}, context);
				if (bounds) {
					const matches = await rankedSearch(
						owner,
						query,
						bounds.before,
						context,
					);
					const results = matches.hits.map(({ entry, role, snippet }) => ({
						item_id: entry,
						role,
						preview: snippet,
					}));
					// SearchHistory ranks at most 20 hits. Its before bound cannot advance rank.
					const cursor = pageCursor(
						[...scope, bounds.before, results.map((item) => item.item_id)],
						args.cursor,
					);
					const start =
						cursor.position === undefined
							? 0
							: results.findIndex((item) => item.item_id === cursor.position);
					if (start < 0) throw new Error("Invalid ranked history cursor");
					return jsonResult(
						browsePage(
							results.slice(start),
							cursor,
							"results",
							(item) => item.item_id,
							{
								ranked_truncated: matches.more,
								...(matches.more
									? { hint: "Top 20 only. Set role for literal search" }
									: {}),
								incomplete: matches.indexedThrough < bounds.through,
								before: bounds.before,
							},
						),
					);
				}
			}
			const page = pageCursor(scope, args.cursor);
			const result = await api.commit(
				async (tx): Promise<Record<string, JsonValue>> => {
					if (action === "read") {
						const entry = await tx.entry(args.item_id as EntryId);
						if (!entry || entry.conversationId !== owner)
							throw new Error(`Item not found: ${args.item_id}`);
						const body = historyText(entry);
						const offset = page.position ?? 0;
						if (offset && offset >= body.length)
							throw new Error("Invalid history read cursor");
						const meta = { item_id: entry.id, ...historyMeta(entry) };
						const available =
							READ_BYTES -
							jsonBytes({ ...meta, text: "", ...page.page(body.length) });
						const end = textPageEnd(body, offset, available);
						if (end === offset && offset < body.length)
							throw new Error("History entry exceeds page budget");
						return {
							...meta,
							text: body.slice(offset, end),
							...page.page(end < body.length ? end : undefined),
						};
					}
					const needle = query.toLowerCase();
					const items: Record<string, JsonValue>[] = [];
					// The call asking is not history yet, and would match its own query.
					const asking =
						owner === api.conversationId
							? (await callingTool(tx, owner, api.taskId))?.round
							: undefined;
					const newest = [
						args.before && args.before - 1,
						asking && asking - 1,
						page.position,
					].filter((id) => id !== undefined);
					let cursor: Cursor | undefined;
					do {
						const batch = await tx.scanEntries(
							{
								conversationId: owner,
								order: "descending",
								...(newest.length
									? { maxEntryId: Math.min(...newest) as EntryId }
									: {}),
							},
							64,
							cursor,
						);
						for (const entry of batch.items) {
							if (entry.conversationId !== owner) continue;
							const meta = historyMeta(entry);
							if (!meta) continue;
							if (args.role && meta.role !== args.role) continue;
							if (args.tool_name && meta.tool_name !== args.tool_name) continue;
							const text = historyText(entry);
							if (!text) continue;
							if (needle && !text.toLowerCase().includes(needle)) continue;
							items.push({
								item_id: entry.id,
								...meta,
								preview: previewOf(text, needle),
								content_chars: text.length,
							});
							if (items.length > BROWSE_PAGE_LIMIT) break;
						}
						if (items.length > BROWSE_PAGE_LIMIT) break;
						cursor = batch.next;
					} while (cursor !== undefined);
					return browsePage(items, page, "results", (item) =>
						Number(item["item_id"]),
					);
				},
				context,
			);
			return jsonResult(result);
		},
	});
}

type Recorded = {
	kind: string;
	model?: readonly Message[];
};

/** Everything a model saw or did, except its private reasoning. */
function historyMeta(entry: Recorded) {
	const message = entry.model?.[0];
	switch (message?.role) {
		case "user":
			return { role: "user" };
		case "assistant": {
			const call = message.content.find((part) => part.type === "toolCall");
			return {
				role: "assistant",
				...(call ? { tool_name: call.name } : {}),
			};
		}
		case "toolResult":
			return { role: "tool", tool_name: message.toolName };
		case "system":
			// Prompt sections and tool declarations are state, not conversation.
			return message.content ? { role: "developer" } : undefined;
		default:
			return undefined;
	}
}

function historyText(entry: Recorded) {
	const content = entry.model?.[0]?.content;
	if (content === undefined || typeof content === "string")
		return content ?? "";
	return content
		.flatMap((part) => {
			switch (part.type) {
				case "text":
					return part.text;
				case "toolCall":
					return JSON.stringify({ tool: part.name, arguments: part.arguments });
				case "image":
					return `[image ${part.mimeType}]`;
				default:
					return [];
			}
		})
		.join("\n");
}

/** The start of an item, or the text around a match. */
function previewOf(text: string, needle: string) {
	const at = needle ? text.toLowerCase().indexOf(needle) : 0;
	const start = Math.max(0, at - PREVIEW_CHARS / 4);
	const end = Math.min(text.length, start + PREVIEW_CHARS);
	return (
		(start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "")
	);
}
