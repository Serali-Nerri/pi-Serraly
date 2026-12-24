import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { SwarmMember } from "./swarm-view.js";
import { flat, clock, fit, type BoardFrame } from "./swarm-frame.js";
const color = (m: SwarmMember): ThemeColor =>
	m.status === "blocked"
		? "warning"
		: m.status === "working"
			? "accent"
			: m.status === "unknown"
				? "dim"
				: "success";

export function drawRoster(frame: BoardFrame) {
	const {
		data,
		s,
		width,
		height,
		members,
		retired,
		member,
		fg,
		muted,
		author,
		bar,
		put,
		header,
		room,
		show,
	} = frame;
	const title = "Swarm board  “" + flat(data.task) + "”";
	const tail =
		" · " +
		data.posts.length +
		" posts · " +
		(data.ended
			? muted("ended")
			: fg(
					s.follow ? "success" : "muted",
					"[follow: " + (s.follow ? "on" : "off") + "]",
				));
	const titleWidth = Math.max(1, width - visibleWidth(tail));
	put(truncateToWidth(title, titleWidth, "…") + tail, { action: "f" });
	if (data.question)
		put(fg("warning", "Needs you · " + flat(data.question)), {
			action: "escape",
		});
	const workers = data.members.slice(1);
	if (!s.zoom && workers.length && height >= 23) {
		put(bar);
		put(
			"Overview " +
				muted(
					"· " +
						workers.filter((m) => m.status === "done").length +
						" of " +
						workers.length +
						" tasks done",
				),
		);
		const count = Math.min(workers.length, Math.floor(height / 8), 7);
		const taskWidth = Math.max(
			1,
			Math.min(
				52,
				width - 26,
				Math.max(
					...workers.slice(0, count).map((m) => visibleWidth(flat(m.task))),
				),
			),
		);
		for (const m of workers.slice(0, count)) {
			const i = members.indexOf(m);
			const label = fit(flat(m.task), taskWidth);
			put(
				"  " +
					fg(color(m), m.status === "done" ? "✓" : "●") +
					" " +
					label +
					"  " +
					muted(m.status + " · ") +
					author(m.agent),
				i < 0 ? {} : { pane: "roster", index: i },
			);
		}
		if (workers.length > count)
			put(muted("  +" + (workers.length - count) + " more"));
	}
	if (show("roster")) {
		put(bar);
		header(
			"roster",
			"Roster · " +
				data.members.length +
				" members · " +
				members.filter((m) => m.status === "working").length +
				" working",
		);
		const cols = Math.max(1, Math.floor(width / 29));
		const cell = Math.floor(width / cols);
		const available =
			s.zoom || height < 18
				? room()
				: Math.max(1, Math.floor(room() * (s.pane === "roster" ? 0.6 : 0.28)));
		const extra =
			s.details && s.pane === "roster"
				? Math.min(
						available - 1,
						retired.length && s.member === members.length ? retired.length : 5,
					)
				: 0;
		const slots = Math.max(1, available - extra);
		const count = Math.ceil(members.length / cols) + (retired.length ? 1 : 0);
		const focus =
			s.member === members.length
				? Math.ceil(members.length / cols)
				: Math.floor(s.member / cols);
		const first = Math.max(0, Math.min(focus, count - slots));
		for (let r = first; r < Math.min(count, first + slots); r++) {
			if (r * cols >= members.length) {
				put(
					(s.pane === "roster" && s.member === members.length ? "> " : "  ") +
						muted(
							"Retired (" +
								retired.length +
								")  " +
								retired.map((m) => flat(m.name)).join(", "),
						),
					{ pane: "roster", index: members.length },
				);
			} else {
				const group = members.slice(r * cols, (r + 1) * cols);
				const cells = group.map((m, j) => {
					const active = s.pane === "roster" && s.member === r * cols + j;
					const last = data.posts.findLast((p) => p.author === m.agent);
					const time = cell >= 29 && last ? clock(last.at) : "";
					return fit(
						(active ? "> " : "  ") +
							fit(author(m.agent), Math.max(1, cell - 19)) +
							" " +
							fg(color(m), m.status.padEnd(9)) +
							muted(time),
						cell,
					);
				});
				put(cells.join(""), { pane: "roster", index: r * cols, cell });
			}
		}
		if (s.details && s.pane === "roster") {
			const detail = member
				? [
						"role: " + member.role,
						...(member.model ? ["model: " + member.model] : []),
						"session: " + member.agent,
						"task: " + member.task,
						"last post: " +
							(data.posts.findLast((p) => p.author === member.agent)?.text ??
								"—"),
					]
				: retired.map((m) => m.name + "   " + (m.model ?? m.role));
			for (const t of detail.slice(0, extra))
				put(muted("    " + flat(t)), { pane: "roster" });
		}
	}
}
