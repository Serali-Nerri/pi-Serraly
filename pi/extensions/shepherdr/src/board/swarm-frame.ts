import { stripVTControlCharacters } from "node:util";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import {
	boardItems,
	type BoardRow,
	type BoardState,
	type Pane,
	type SwarmData,
} from "./swarm-view.js";

function plain(value: string) {
	return stripVTControlCharacters(value)
		.replace(/[^\P{Cc}\n]/gu, " ")
		.replace(/[\u2028\u2029]/g, " ");
}
const flat = (value: string) => plain(value).replace(/\s+/g, " ").trim();
const clock = (at: number) => new Date(at).toTimeString().slice(0, 5);
const fit = (text: string, width: number) => {
	const clipped = truncateToWidth(text, width, "…");
	return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
};
export function boardFrame(
	data: SwarmData,
	s: BoardState,
	theme: Theme,
	width: number,
	height: number,
) {
	const items = boardItems(data, s);
	const fg = (tone: ThemeColor, text: string) => theme.fg(tone, text);
	const muted = (text: string) => fg("muted", text);
	const name = (id: string) =>
		flat(data.members.find((m) => m.agent === id)?.name ?? id);
	const author = (id: string) =>
		fg(id === data.members[0]?.agent ? "warning" : "accent", name(id));
	const wrap = (text: string) =>
		wrapTextWithAnsi(plain(text), Math.max(1, width - 3)).map(
			(line) => "  " + line,
		);
	const bar = fg("dim", "─".repeat(width));
	const lines: BoardRow[] = [];
	const put = (text: string, meta: Omit<BoardRow, "text"> = {}) =>
		lines.push({ text, ...meta });
	const header = (pane: Pane, label: string) =>
		put(fg(s.pane === pane ? "accent" : "muted", label), { pane });
	const room = () => Math.max(0, height - lines.length - 3);
	const show = (pane: Pane) => (!s.zoom && height >= 18) || s.pane === pane;
	return {
		data,
		s,
		width,
		height,
		...items,
		fg,
		muted,
		name,
		author,
		wrap,
		bar,
		lines,
		put,
		header,
		room,
		show,
	};
}
export { flat, clock, fit };
export type BoardFrame = ReturnType<typeof boardFrame>;
