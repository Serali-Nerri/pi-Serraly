import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
	matchesKey,
	SelectList,
	Text,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { isActive, taskLine, type TaskScheduler } from "./scheduler.js";

export async function showTaskPanel(
	ctx: ExtensionCommandContext,
	scheduler: TaskScheduler,
	subscribe: (listener: () => void) => () => void,
): Promise<string | undefined> {
	let unsubscribe: (() => void) | undefined;
	try {
		return await ctx.ui.custom<string | undefined>(
			(tui, theme, keys, done) => {
				let list: SelectList;
				const rebuild = () => {
					const selected = list?.getSelectedItem()?.value;
					const tasks = [...scheduler.tasks.values()];
					list = new SelectList(
						tasks.map((task) => ({
							value: task.id,
							label: `#${task.id} ${task.kind} ${task.status}`,
							description:
								task.prompt.replace(/\s+/g, " ").slice(0, 120) ||
								(task.kind === "timer"
									? `${task.durationSeconds}s`
									: task.expression),
						})),
						Math.max(3, Math.min(12, tui.terminal.rows - 8)),
						{
							selectedPrefix: (text) => theme.fg("accent", text),
							selectedText: (text) => theme.fg("accent", text),
							description: (text) => theme.fg("muted", text),
							scrollInfo: (text) => theme.fg("dim", text),
							noMatch: () => theme.fg("dim", "No schedule entries."),
						},
					);
					const index = tasks.findIndex((task) => task.id === selected);
					if (index >= 0) list.setSelectedIndex(index);
					list.onSelect = (item) => done(item.value);
					list.onCancel = () => done(undefined);
				};
				rebuild();
				unsubscribe = subscribe(() => {
					rebuild();
					tui.requestRender();
				});
				return {
					capturesViewportInput: true,
					render(width: number) {
						const tasks = [...scheduler.tasks.values()];
						const active = tasks.filter(isActive).length;
						const task = scheduler.tasks.get(
							list.getSelectedItem()?.value ?? "",
						);
						return [
							...new Text(
								theme.fg(
									"accent",
									`Schedules — ${active} active, ${tasks.length} entries`,
								),
								0,
								0,
							).render(width),
							...list.render(width),
							...new Text(
								theme.fg(
									"dim",
									task
										? taskLine(task)
										: "Session-scoped; no background daemon.",
								),
								0,
								0,
							).render(width),
							...new Text(
								theme.fg(
									"dim",
									`${keys.getKeys("tui.select.confirm").join("/")} details · k cancel · x clear finished · ${keys.getKeys("tui.select.cancel").join("/")} close`,
								),
								0,
								0,
							).render(width),
						].map((line) => truncateToWidth(line, width));
					},
					invalidate() {
						list.invalidate();
					},
					handleInput(data: string) {
						if (
							keys.matches(data, "tui.select.cancel") ||
							matchesKey(data, "ctrl+c")
						) {
							done(undefined);
							return;
						}
						if (matchesKey(data, "k")) {
							const selected = list.getSelectedItem()?.value;
							if (selected) scheduler.cancel(selected);
						} else if (matchesKey(data, "x")) {
							scheduler.clearFinished();
						} else {
							list.handleInput(data);
						}
						tui.requestRender();
					},
				};
			},
			{ blocked: { kind: "question", message: "Manage schedules" } },
		);
	} finally {
		unsubscribe?.();
	}
}
