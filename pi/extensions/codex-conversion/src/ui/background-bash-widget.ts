import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { CodexConversionConfig } from "../adapter/activation/config.ts";
import { renderTerminalOutput } from "../tools/exec/output.ts";
import type {
	ExecSessionManager,
	ExecSessionSnapshot,
} from "../tools/exec/session-manager.ts";

export const BACKGROUND_BASH_WIDGET_ID = "codex-background-bashes";
const OUTPUT_TAIL_CHARS = 4_000;

type BackgroundShellShortcuts = Pick<
	CodexConversionConfig["ui"],
	| "backgroundShellCloseShortcut"
	| "backgroundShellNextShortcut"
	| "backgroundShellPrevShortcut"
	| "backgroundShellToggleShortcut"
>;

export interface BackgroundBashWidgetState {
	activeSessionId?: number | undefined;
	folded: boolean;
	ctx?: ExtensionContext | undefined;
}

interface BackgroundBashWidgetRenderCache {
	ctx: ExtensionContext;
	palette: string;
	folded: boolean;
	lines: readonly string[] | undefined;
	activeSessionId: number | undefined;
	activeUpdatedAt: number | undefined;
	activeOutputTail: string | undefined;
	sessionCount: number;
}

const renderCaches = new WeakMap<
	BackgroundBashWidgetState,
	BackgroundBashWidgetRenderCache
>();

export function resetBackgroundBashWidgetCache(
	state: BackgroundBashWidgetState,
): void {
	renderCaches.delete(state);
}

function sameLines(
	previous: readonly string[] | undefined,
	next: readonly string[],
): boolean {
	if (!previous || previous.length !== next.length) return false;
	for (let i = 0; i < previous.length; i++) {
		if (previous[i] !== next[i]) return false;
	}
	return true;
}

function truncate(text: string, maxLength: number): string {
	return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function ageLabel(timestamp: number): string {
	const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	return `${Math.floor(minutes / 60)}h`;
}

function statusLabel(session: ExecSessionSnapshot): {
	text: string;
	tone: "warning" | "success" | "error";
} {
	if (session.terminating) return { text: "terminating", tone: "warning" };
	if (session.running) return { text: "running", tone: "warning" };
	if (session.exitCode === 0) return { text: "exited 0", tone: "success" };
	return { text: `failed ${session.exitCode ?? "?"}`, tone: "error" };
}

function sessionLabel(
	ctx: ExtensionContext,
	session: ExecSessionSnapshot,
	activeSessionId: number,
): string {
	const theme = ctx.ui.theme;
	const label = String(session.id);
	if (session.id === activeSessionId) return theme.fg("accent", `[${label}]`);
	if (session.running) return theme.fg("warning", label);
	return theme.fg(session.exitCode === 0 ? "success" : "error", label);
}

function resolveActiveSessionId(
	state: BackgroundBashWidgetState,
	snapshots: ExecSessionSnapshot[],
): number {
	const requested = state.activeSessionId;
	if (
		requested !== undefined &&
		snapshots.some((session) => session.id === requested)
	)
		return requested;
	const fallback = snapshots[0]!.id;
	state.activeSessionId = fallback;
	return fallback;
}

export function renderBackgroundBashWidget(
	ctx: ExtensionContext,
	state: BackgroundBashWidgetState,
	sessions: ExecSessionManager,
	config: BackgroundShellShortcuts,
	options?: { outputOnly?: boolean | undefined },
): void {
	if (ctx.mode !== "tui") return;
	const cache = renderCaches.get(state);
	const theme = ctx.ui.theme;
	// Pi keeps the theme proxy stable across palette changes.
	const palette = (
		["accent", "warning", "success", "error", "dim", "muted"] as const
	)
		.map((tone) => theme.fg(tone, " "))
		.join("");
	const samePalette = cache?.ctx === ctx && cache.palette === palette;
	if (options?.outputOnly && state.folded && samePalette && cache.folded)
		return;
	const snapshots = sessions.listSessions(state.folded ? 0 : OUTPUT_TAIL_CHARS);
	if (snapshots.length === 0) {
		state.activeSessionId = undefined;
		state.folded = true;
		if (!cache || cache.ctx !== ctx || cache.lines !== undefined) {
			renderCaches.set(state, {
				ctx,
				palette,
				folded: true,
				lines: undefined,
				activeSessionId: undefined,
				activeUpdatedAt: undefined,
				activeOutputTail: undefined,
				sessionCount: 0,
			});
			ctx.ui.setWidget(BACKGROUND_BASH_WIDGET_ID, undefined);
		}
		return;
	}
	const activeSessionId = resolveActiveSessionId(state, snapshots);
	const active =
		snapshots.find((session) => session.id === activeSessionId) ??
		snapshots[0]!;
	if (
		options?.outputOnly &&
		samePalette &&
		cache.folded === state.folded &&
		cache.lines !== undefined &&
		cache.activeSessionId === active.id &&
		cache.activeUpdatedAt === active.updatedAt &&
		cache.activeOutputTail === active.outputTail &&
		cache.sessionCount === snapshots.length
	) {
		return;
	}
	const activeStatus = statusLabel(active);
	const sessionNumbers = snapshots
		.map((session) => sessionLabel(ctx, session, active.id))
		.join(" ");
	const lines = [
		`${theme.fg("accent", "╭─ codex shell")} ${theme.fg(activeStatus.tone, activeStatus.text)} ${theme.fg("dim", `sessions ${sessionNumbers}`)}`,
	];

	if (!state.folded) {
		lines.push(`${theme.fg("muted", "│ $")} ${truncate(active.command, 120)}`);
		const output = renderTerminalOutput(active.outputTail).trimEnd();
		if (output) {
			for (const line of output.split("\n").slice(-6)) {
				lines.push(
					`${theme.fg("muted", "│")} ${theme.fg("dim", truncate(line, 160))}`,
				);
			}
		} else {
			lines.push(
				`${theme.fg("muted", "│")} ${theme.fg("dim", "(no output yet)")}`,
			);
		}
		lines.push(
			`${theme.fg("muted", "│")} ${theme.fg("dim", `session ${active.id} · updated ${ageLabel(active.updatedAt)} ago`)}`,
		);
	}

	lines.push(
		`${theme.fg("muted", "╰─")} ${theme.fg("dim", `${config.backgroundShellPrevShortcut}/${config.backgroundShellNextShortcut} select · ${config.backgroundShellToggleShortcut} fold/open · ${config.backgroundShellCloseShortcut} close`)}`,
	);
	const unchanged = cache?.ctx === ctx && sameLines(cache.lines, lines);
	renderCaches.set(state, {
		ctx,
		palette,
		folded: state.folded,
		lines,
		activeSessionId: active.id,
		activeUpdatedAt: active.updatedAt,
		activeOutputTail: active.outputTail,
		sessionCount: snapshots.length,
	});
	if (unchanged) return;
	ctx.ui.setWidget(BACKGROUND_BASH_WIDGET_ID, lines, {
		placement: "aboveEditor",
	});
}

export function registerBackgroundBashWidgetShortcuts(
	pi: ExtensionAPI,
	state: BackgroundBashWidgetState,
	sessions: ExecSessionManager,
	config: BackgroundShellShortcuts,
	isEnabled: () => boolean,
): void {
	function rerender(ctx: ExtensionContext): void {
		if (!isEnabled()) return;
		state.ctx = ctx;
		renderBackgroundBashWidget(ctx, state, sessions, config);
	}

	pi.registerShortcut(config.backgroundShellToggleShortcut as "alt+w", {
		description: "Fold or open Codex background shell widget",
		handler: async (ctx) => {
			if (!isEnabled()) return;
			state.folded = !state.folded;
			rerender(ctx);
		},
	});
	pi.registerShortcut(config.backgroundShellPrevShortcut as "alt+q", {
		description: "Previous Codex background shell",
		handler: async (ctx) => {
			if (!isEnabled()) return;
			const snapshots = sessions.listSessions(0);
			const count = snapshots.length;
			if (count > 0) {
				const activeIndex = Math.max(
					0,
					snapshots.findIndex(
						(session) => session.id === state.activeSessionId,
					),
				);
				state.activeSessionId =
					snapshots[(activeIndex + count - 1) % count]!.id;
			}
			rerender(ctx);
		},
	});
	pi.registerShortcut(config.backgroundShellNextShortcut as "alt+e", {
		description: "Next Codex background shell",
		handler: async (ctx) => {
			if (!isEnabled()) return;
			const snapshots = sessions.listSessions(0);
			const count = snapshots.length;
			if (count > 0) {
				const activeIndex = Math.max(
					0,
					snapshots.findIndex(
						(session) => session.id === state.activeSessionId,
					),
				);
				state.activeSessionId = snapshots[(activeIndex + 1) % count]!.id;
			}
			rerender(ctx);
		},
	});
	pi.registerShortcut(config.backgroundShellCloseShortcut as "alt+r", {
		description: "Close active Codex background shell",
		handler: async (ctx) => {
			if (!isEnabled()) return;
			const snapshots = sessions.listSessions(0);
			const snapshot =
				snapshots.find((session) => session.id === state.activeSessionId) ??
				snapshots[0];
			if (snapshot) sessions.terminateSession(snapshot.id);
			rerender(ctx);
		},
	});
}
