import {
	change,
	onOff,
	type RecommendedChange,
} from "../shared/recommended/confirm.js";
import { RECOMMENDED_NOTES } from "../shared/settings.js";
import type { NotesSettings } from "./settings.js";

const minutes = (value: number) => (value ? `${value} min` : "off");
const tokens = (value: number) => (value ? `${value / 1000}k tokens` : "off");

/** Where notes are stored and which models are on the whitelist stay as they are. */
export function recommendedNotes(settings: NotesSettings): NotesSettings {
	return { ...settings, ...RECOMMENDED_NOTES, active: "all" };
}

export function notesChanges(now: NotesSettings): RecommendedChange[] {
	const best = recommendedNotes(now);
	return [
		...change("Notes", now.active, best.active),
		...change(
			"Normal compaction",
			onOff(now.normalCompaction),
			onOff(best.normalCompaction),
		),
		...change(
			"Task-completion rollover",
			onOff(now.taskCompletionRollover),
			onOff(best.taskCompletionRollover),
		),
		...change(
			"Task-boundary reminder",
			tokens(now.taskBoundaryReminder),
			tokens(best.taskBoundaryReminder),
		),
		...change(
			"Idle rollover",
			minutes(now.idleMinutes),
			minutes(best.idleMinutes),
		),
		...change("Rollover tail", now.rolloverTail, best.rolloverTail),
		...change(
			"New window requests",
			now.newWindowRequests,
			best.newWindowRequests,
		),
		...change(
			"Ranked history search",
			onOff(now.rankedHistorySearch),
			onOff(best.rankedHistorySearch),
		),
		...change(
			"Note-save markers",
			onOff(now.noteSaveMarkers),
			onOff(best.noteSaveMarkers),
		),
		...change(
			"Share subagent context",
			onOff(now.shareSubagentContext),
			onOff(best.shareSubagentContext),
		),
	];
}
