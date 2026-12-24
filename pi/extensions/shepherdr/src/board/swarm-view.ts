import type { AgentStatus } from "../types.js";

export interface SwarmMember {
	agent: string;
	name: string;
	role: string;
	task: string;
	status: AgentStatus;
	terminal: string;
	sessionFile: string;
	machine?: string;
	model?: string;
	retired?: boolean;
}
export interface SwarmData {
	task: string;
	posts: {
		id: string;
		author: string;
		text: string;
		at: number;
		notify: string[];
	}[];
	members: SwarmMember[];
	ended?: boolean;
	question?: string;
	firstSeq?: number;
}
export type Pane = "roster" | "posts" | "message";
export interface BoardRow {
	text: string;
	pane?: Pane;
	index?: number;
	cell?: number;
	action?: string;
	keys?: { start: number; end: number; key: string }[];
}
export interface BoardState {
	pane: Pane;
	filter: string;
	selected: string;
	member: number;
	details: boolean;
	message: boolean;
	expanded: boolean;
	follow: boolean;
	zoom: boolean;
	scroll: number;
	maxScroll: number;
	page: number;
	canMessage: boolean;
	canPeek: boolean;
	inspection?: { member: SwarmMember; text: string };
}
export function boardItems(data: SwarmData, state: BoardState) {
	const members = data.members.filter((m) => !m.retired);
	const retired = data.members.filter((m) => m.retired);
	const posts = data.posts
		.map((post, i) => ({ ...post, seq: (data.firstSeq ?? 1) + i }))
		.filter(
			(p) =>
				!state.filter ||
				p.author === state.filter ||
				p.notify.includes(state.filter),
		);
	const index = state.follow
		? posts.length - 1
		: Math.max(
				0,
				posts.findIndex((p) => p.id === state.selected),
			);
	const post = posts[index];
	if (!post && state.pane === "message") state.pane = "posts";
	if (post?.id !== state.selected) {
		state.selected = post?.id ?? "";
		if (!state.inspection) state.scroll = 0;
	}
	state.member = Math.max(
		0,
		Math.min(state.member, members.length - (retired.length ? 0 : 1)),
	);
	const agent =
		state.pane === "roster" ? members[state.member]?.agent : post?.author;
	const member = data.members.find((m) => m.agent === agent);
	return { members, retired, posts, index, post, member };
}
