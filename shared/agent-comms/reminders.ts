/** Pressure takes precedence. An urgent reminder also covers the lower threshold. */
export function reminderProgress(
	used: number,
	contextWindow: number,
	interval: number,
) {
	const percent = (used / contextWindow) * 100;
	return {
		level: percent >= 90 ? 90 : percent >= 85 ? 85 : 0,
		milestone: interval > 0 ? Math.floor(used / interval) * interval : 0,
	};
}

export function nextReminder(
	progress: ReturnType<typeof reminderProgress>,
	previousLevel: number,
	previousMilestone: number,
) {
	const { level, milestone } = progress;
	if (level > previousLevel)
		return { kind: level === 90 ? "urgent" : "reminder", level } as const;
	if (milestone > previousMilestone)
		return { kind: "task-boundary", level: 0, milestone } as const;
}

function tokenLabel(tokens: number): string {
	return tokens >= 1_000_000 && tokens % 1_000_000 === 0
		? `${tokens / 1_000_000}M`
		: `${Math.round(tokens / 1000)}k`;
}

export function renderTaskBoundaryReminder(
	usedTokens: number,
	contextWindow: number,
	hasWindowCheckpoint: boolean,
	taskCompletionRollover: boolean,
): string {
	const checkpoint = hasWindowCheckpoint
		? "State changed since last save→MUST update checkpoint via notes"
		: "No checkpoint this window→MUST save state via notes before continuing";
	const rollover = taskCompletionRollover
		? "Switching focus or finishing work→save notes→new_context. resume:true→continue, resume:false→entire request complete"
		: "Switching focus→save notes→new_context. Finishing work→save notes";
	return [
		"<context_window_reminder>",
		`~${tokenLabel(usedTokens)}/${tokenLabel(contextWindow)} context used. Larger context→costlier turns`,
		checkpoint,
		rollover,
		"</context_window_reminder>",
	].join("\n");
}

export function renderPressureReminder(
	remainingPercent: number,
	urgent: boolean,
): string {
	return [
		"<context_window_reminder>",
		`${urgent ? "Urgent: " : ""}${remainingPercent}% context left. Save checkpoint via notes→new_context ${urgent ? "now, before other work" : "before continuing work"}`,
		"</context_window_reminder>",
	].join("\n");
}
