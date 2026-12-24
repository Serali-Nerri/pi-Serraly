import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { BoardRow, BoardState, Pane, SwarmData } from "./swarm-view.js";
import { boardFrame, flat, clock, fit } from "./swarm-frame.js";
import { drawRoster } from "./swarm-roster.js";
export function renderBoard(
	data: SwarmData,
	s: BoardState,
	theme: Theme,
	width: number,
	height: number,
): BoardRow[] {
	const frame = boardFrame(data, s, theme, width, height);
	const {
		members,
		retired,
		posts,
		index,
		post,
		member,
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
	} = frame;
	const display = (text: string[], pane?: Pane) => {
		s.page = Math.max(1, room() - 1);
		s.maxScroll = Math.max(0, text.length - room());
		s.scroll = Math.min(s.maxScroll, s.scroll);
		for (const line of text.slice(s.scroll, s.scroll + room()))
			put(line, pane ? { pane } : {});
	};
	const finish = (status: string, keys: string) => {
		while (lines.length < height - 3) put("");
		put(bar);
		put(status);
		let legend = " ";
		const targets = [];
		for (const label of keys.split(" · ")) {
			if (targets.length) legend += muted(" · ");
			const start = visibleWidth(legend);
			const key = label.split(" ")[0]!;
			legend += fg("accent", key) + muted(label.slice(key.length));
			targets.push({
				start,
				end: visibleWidth(legend),
				key: key === "esc" ? "escape" : key,
			});
		}
		put(legend, { keys: targets });
		return lines
			.slice(0, height)
			.map((r) => ({ ...r, text: fit(r.text, width) }));
	};
	if (s.inspection) {
		const { member: m, text } = s.inspection;
		put(author(m.agent) + "  " + muted(flat(m.role) + " · " + m.status));
		put(bar);
		const detail = [
			fg("accent", "Prompt"),
			...wrap(m.task),
			"",
			fg("accent", "Worker activity"),
			...wrap(text),
		];
		display(detail);
		return finish(
			s.scroll +
				1 +
				"–" +
				Math.min(detail.length, s.scroll + s.page + 1) +
				" of " +
				detail.length +
				" lines",
			"up scroll · down scroll" +
				(s.canPeek && !m.retired ? " · g peek" : "") +
				(s.canMessage && !m.retired ? " · m message" : "") +
				" · esc back",
		);
	}
	drawRoster(frame);
	const recipients = (notify: string[]) =>
		notify.map((n) => "@" + name(n)).join(" ");
	const message = post
		? [recipients(post.notify), post.text].filter(Boolean).join(" ")
		: "";
	if (show("posts")) {
		put(bar);
		header(
			"posts",
			"Posts · " +
				(s.filter
					? "by or to " + name(s.filter) + " · " + posts.length + " of "
					: "") +
				data.posts.length +
				" total",
		);
		const reserve =
			s.message && show("message") && post
				? Math.max(3, Math.floor(room() * 0.44))
				: 0;
		const slots = Math.max(1, room() - reserve);
		const full = s.expanded ? wrap(message) : [];
		const count = Math.max(1, slots - full.length);
		const first = Math.max(
			0,
			Math.min(index - Math.floor(count / 2), posts.length - count),
		);
		if (s.pane === "posts") s.page = count;
		if (!posts.length) put(muted("  No matching posts"));
		for (let i = first; i < Math.min(posts.length, first + count); i++) {
			const p = posts[i]!;
			const row = { pane: "posts" as const, index: i };
			const prefix =
				(i === index ? "> " : "  ") +
				fit("#" + p.seq, 5) +
				muted(clock(p.at)) +
				" " +
				fit(author(p.author), Math.min(19, Math.floor(width / 4))) +
				" ";
			const expanded = i === index && s.expanded;
			put(
				prefix +
					(expanded ? "" : muted(recipients(p.notify) + " ") + flat(p.text)),
				row,
			);
			if (expanded)
				for (const t of full.slice(0, slots - 1)) put("  " + t, row);
		}
	}
	if (s.message && show("message") && post && room() >= 2) {
		put(bar);
		header(
			"message",
			"Message · #" +
				post.seq +
				" " +
				name(post.author) +
				" · " +
				clock(post.at),
		);
		if (s.pane === "message") display(wrap(message), "message");
		else
			for (const line of wrap(message).slice(0, room()))
				put(line, { pane: "message" });
	}
	const roster = s.pane === "roster";
	const status = roster
		? "Member " +
			(s.member + 1) +
			"/" +
			(members.length + Number(!!retired.length)) +
			": " +
			(member ? name(member.agent) + " (" + member.status + ")" : "Retired")
		: post
			? "Post " +
				(index + 1) +
				"/" +
				posts.length +
				"  (#" +
				post.seq +
				" by " +
				name(post.author) +
				" at " +
				clock(post.at) +
				")"
			: "No posts";
	const actions = roster
		? "enter " + (s.details ? "collapse" : "details")
		: s.pane === "message"
			? "[ prev · ] next post"
			: "enter " +
				(s.message ? "hide" : "show") +
				" message · space " +
				(s.expanded ? "collapse" : "expand");
	const worker = member && member !== data.members[0] && !member.retired;
	const keys =
		"tab switch pane · " +
		actions +
		(member ? " · p filter" : "") +
		(worker ? " · o inspect" : "") +
		(worker && s.canPeek ? " · g peek" : "") +
		(worker && s.canMessage ? " · m message" : "") +
		(s.pane === "posts" ? " · f follow" : "") +
		" · z " +
		(s.zoom ? "restore" : "zoom") +
		" · esc back";
	return finish(
		status,
		width > visibleWidth(keys)
			? keys
			: keys
					.replace(" switch pane", "")
					.replace(/(show|hide) message/, "$1")
					.replace(" next post", " next"),
	);
}
