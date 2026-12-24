import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	parseKey,
	isKeyRelease,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { renderBoard } from "./swarm-layout.js";
import { fit, flat } from "./swarm-frame.js";
import { swarmMessage, type SendToWorker } from "./swarm-message.js";
import {
	boardItems,
	type BoardRow,
	type BoardState,
	type Pane,
	type SwarmData,
	type SwarmMember,
} from "./swarm-view.js";
export type { SwarmData, SwarmMember } from "./swarm-view.js";

export function openSwarmBoard(
	ctx: ExtensionContext,
	read: () => SwarmData,
	inspect: (member: SwarmMember) => Promise<string>,
	send?: SendToWorker,
	peek?: (worker: SwarmMember, signal: AbortSignal) => Promise<void>,
) {
	const state: BoardState = {
		pane: "posts",
		filter: "",
		selected: "",
		member: 0,
		details: false,
		message: true,
		expanded: false,
		follow: true,
		zoom: false,
		scroll: 0,
		maxScroll: 0,
		page: 1,
		canMessage: !!send,
		canPeek: !!peek,
	};
	let refresh = () => {},
		finish = () => {},
		closed = false;
	const lifetime = new AbortController();
	const close = () => {
		if (!closed) {
			closed = true;
			lifetime.abort();
			finish();
		}
	};
	void ctx.ui
		.custom<void>(
			(tui, theme, _keys, done) => {
				finish = done;
				refresh = () => {
					if (!closed) tui.requestRender();
				};
				let rows: BoardRow[] = [];
				const message = send && swarmMessage(send, refresh);
				let opening = false;
				let error = "";
				function navigate(key: string) {
					error = "";
					if (opening && key !== "escape") return;
					const s = state;
					const data = read();
					const { members, retired, posts, index, member } = boardItems(
						data,
						s,
					);
					const move =
						key === "up"
							? -1
							: key === "down"
								? 1
								: key === "pageUp"
									? -s.page
									: key === "pageDown"
										? s.page
										: key === "home"
											? -Infinity
											: key === "end"
												? Infinity
												: 0;
					if (key === "escape") {
						if (s.inspection) {
							delete s.inspection;
							s.scroll = 0;
						} else if (s.zoom) s.zoom = false;
						else if (s.pane === "message") s.pane = "posts";
						else if (s.filter) s.filter = "";
						else close();
						return;
					}
					const worker = s.inspection?.member ?? member;
					if (
						key === "g" &&
						peek &&
						worker &&
						worker !== data.members[0] &&
						!worker.retired
					) {
						opening = true;
						void peek(worker, lifetime.signal)
							.catch((cause: unknown) => {
								error = flat(String(cause));
							})
							.finally(() => {
								opening = false;
								refresh();
							});
						return;
					}
					if (s.inspection) {
						if (key === "m" && !s.inspection.member.retired)
							message?.start(s.inspection.member);
						if (move)
							s.scroll = Math.max(0, Math.min(s.maxScroll, s.scroll + move));
						return;
					}
					if (
						key === "m" &&
						member &&
						!member.retired &&
						member !== data.members[0]
					) {
						message?.start(member);
					} else if (key === "tab" || key === "shift+tab") {
						const panes: Pane[] =
							s.message && posts.length
								? ["posts", "message", "roster"]
								: ["posts", "roster"];
						s.pane =
							panes[
								(panes.indexOf(s.pane) +
									(key === "tab" ? 1 : panes.length - 1)) %
									panes.length
							]!;
					} else if (key === "z") s.zoom = !s.zoom;
					else if (key === "enter" && s.pane === "roster")
						s.details = !s.details;
					else if (key === "enter" && s.pane === "posts") {
						s.message = !s.message;
						s.expanded = false;
						s.scroll = 0;
					} else if (key === "space" && s.pane === "posts") {
						s.expanded = !s.expanded;
						s.message = false;
						s.scroll = 0;
					} else if (key === "f") s.follow = !s.follow;
					else if (key === "p" && member) {
						s.filter = s.filter === member.agent ? "" : member.agent;
						s.pane = "posts";
						s.follow = false;
						s.scroll = 0;
					} else if (
						key === "o" &&
						member &&
						member.agent !== data.members[0]?.agent
					) {
						const entry = { member, text: "Loading…" };
						s.inspection = entry;
						s.scroll = 0;
						void inspect(member)
							.catch((error: unknown) => String(error))
							.then((text) => {
								if (!closed && s.inspection === entry) {
									entry.text = text;
									refresh();
								}
							});
					} else if (move && s.pane === "roster") {
						s.member = Math.max(
							0,
							Math.min(
								members.length - (retired.length ? 0 : 1),
								s.member + move,
							),
						);
						s.details = false;
					} else if (move && s.pane === "message")
						s.scroll = Math.max(0, Math.min(s.maxScroll, s.scroll + move));
					else if ((move && s.pane === "posts") || key === "[" || key === "]") {
						const delta = key === "[" ? -1 : key === "]" ? 1 : move;
						const next =
							posts[Math.max(0, Math.min(posts.length - 1, index + delta))];
						if (next) {
							s.follow = false;
							s.selected = next.id;
							s.scroll = 0;
						}
					}
				}
				function mouse(e: TuiMouseEvent) {
					if (message?.editing) return { handled: true };
					const row = rows[e.y];
					if (!row) return;
					if (e.type === "wheel") {
						if (row.pane && !state.inspection) state.pane = row.pane;
						const delta = e.wheelDelta ?? 0;
						for (let i = 0; i < Math.min(10, Math.abs(delta)); i++)
							navigate(delta < 0 ? "up" : "down");
					} else if (e.type === "click" && e.button === "left") {
						const key =
							row.keys?.find((k) => e.x >= k.start && e.x < k.end)?.key ??
							row.action;
						if (key) navigate(key);
						else if (row.pane && !state.inspection) {
							state.pane = row.pane;
							if (row.index !== undefined) {
								if (row.pane === "roster") {
									const index =
										row.index + (row.cell ? Math.floor(e.x / row.cell) : 0);
									if (
										row.cell &&
										(index >= boardItems(read(), state).members.length ||
											e.x >= row.cell * Math.floor(e.width / row.cell))
									)
										return;
									state.details =
										state.member === index ? !state.details : true;
									state.member = index;
								} else if (row.pane === "posts") {
									state.selected =
										boardItems(read(), state).posts[row.index]?.id ?? "";
									state.follow = false;
									state.message = true;
									state.expanded = false;
									state.scroll = 0;
								}
								if (e.clickCount === 2) navigate("o");
							}
						}
					} else return;
					return { handled: true, render: true };
				}
				return {
					invalidate() {},
					handleMouse: mouse,
					handleInput(input: string) {
						if (isKeyRelease(input)) return;
						if (message?.handleInput(input)) {
							refresh();
							return;
						}
						const key = parseKey(input);
						if (key) {
							navigate(key);
							refresh();
						}
					},
					render(width: number) {
						rows = renderBoard(read(), state, theme, width, tui.terminal.rows);
						message?.render(rows, width);
						if ((error || opening) && rows.length >= 2)
							rows[rows.length - 2] = {
								text: fit(error || "Opening worker…", width),
							};
						return rows.map((r) => r.text);
					},
				};
			},
			{
				overlay: true,
				overlayOptions: { anchor: "top-center", width: "100%" },
			},
		)
		.catch((error: unknown) => ctx.ui.notify(String(error), "error"))
		.finally(() => {
			lifetime.abort();
			closed = true;
		});
	return { refresh: () => refresh(), close };
}
