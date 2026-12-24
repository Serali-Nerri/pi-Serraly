import { plugin } from "@earendil-works/pi-roam/v1";

export const WindowEntry = plugin("howaboua.comms").entry<{ number: number }>(
	"context-window",
);

// Keep the persisted entry kinds, which predate the unified Comms namespace.
export const AdvisoryEntry = plugin("howaboua.context").entry<{
	windowId: string;
	level: number;
	threshold?: number;
	observedAt: number;
}>("advisory");
export type BoardNoticePost = {
	author: string;
	channel: string;
	preview: string;
};
/** Entries saved before posts were recorded have no data. */
export const BoardNoticeEntry = plugin("howaboua.agents.board").entry<{
	posts: BoardNoticePost[];
} | null>("notice");
/** What `/compact` leaves in the agent's context. Never drawn. */
export const CompactionTailEntry =
	plugin("howaboua.context").entry<never>("compaction-tail");
/** `/compact` found no recent notes, so Comms asked the agent to save some. */
export const CheckpointRequestEntry = plugin("howaboua.context").entry<{
	instructions?: string;
}>("checkpoint-request");
/** A participant asked an idle swarm member to act. */
export const BoardWakeEntry = plugin("howaboua.agents.board").entry<{
	posts: BoardNoticePost[];
}>("wake");
