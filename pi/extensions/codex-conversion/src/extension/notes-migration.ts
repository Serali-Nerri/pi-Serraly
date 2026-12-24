import { statSync } from "node:fs";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	getCodexConversionConfigPath,
	getProjectCodexConversionConfigPath,
	readLegacyCodexNotesConfig,
} from "../adapter/activation/config-store.ts";

function statStamp(path: string): string | undefined {
	try {
		const stats = statSync(path);
		return `${stats.mtimeMs}:${stats.size}:${stats.ino}:${stats.ctimeMs}`;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | undefined)?.code;
		if (code === "ENOENT" || code === "ENOTDIR") return "missing";
		return undefined;
	}
}

/** Upgrade admission only. Notes remains the sole continuity owner. */
export function registerNotesMigrationGuard(pi: ExtensionAPI): void {
	let cached:
		| {
				globalPath: string;
				projectPath: string | undefined;
				projectTrusted: boolean;
				globalStamp: string;
				projectStamp: string;
				result: ReturnType<typeof readLegacyCodexNotesConfig>;
		  }
		| undefined;

	const readCachedLegacyConfig = (
		ctx: ExtensionContext,
	): ReturnType<typeof readLegacyCodexNotesConfig> => {
		const projectTrusted = ctx.isProjectTrusted();
		const globalPath = getCodexConversionConfigPath();
		const projectPath = projectTrusted
			? getProjectCodexConversionConfigPath(ctx.cwd)
			: undefined;
		const globalStamp = statStamp(globalPath);
		const projectStamp = projectPath ? statStamp(projectPath) : "none";
		if (
			cached &&
			globalStamp !== undefined &&
			projectStamp !== undefined &&
			cached.globalPath === globalPath &&
			cached.projectPath === projectPath &&
			cached.projectTrusted === projectTrusted &&
			cached.globalStamp === globalStamp &&
			cached.projectStamp === projectStamp
		) {
			return cached.result;
		}
		const result = readLegacyCodexNotesConfig({
			cwd: ctx.cwd,
			projectTrusted,
			globalConfigPath: globalPath,
		});
		if (globalStamp !== undefined && projectStamp !== undefined) {
			cached = {
				globalPath,
				projectPath,
				projectTrusted,
				globalStamp,
				projectStamp,
				result,
			};
		} else {
			cached = undefined;
		}
		return result;
	};

	const blocked = (ctx: ExtensionContext): boolean => {
		const legacy = readCachedLegacyConfig(ctx);
		if (!legacy) return false;
		let available = false;
		// Projection availability is independent of the user's Notes model whitelist.
		pi.events.emit("pi-notes-compaction:owner:v1", {
			protocol: 1,
			projection: () => {
				available = true;
			},
		});
		if (available) return false;
		const message = `PCC upgrade requires Notes: ${legacy.path} still sets compaction.continuity to "${legacy.continuity}", but Notes is unavailable. No turn will run. Install Agent Comms with "pi install npm:@thelya/pi-agent-comms", then /reload. If it is already installed, resolve any Notes startup error. To continue without Notes, explicitly set compaction.continuity to "compaction" in that file.`;
		ctx.ui.notify(message, "error");
		if (!ctx.hasUI) console.error(message);
		return true;
	};
	pi.on("input", (_event, ctx) =>
		blocked(ctx) ? { action: "handled" } : undefined,
	);
	pi.on("before_agent_start", (_event, ctx) => {
		// Custom-message kickoffs bypass input. Hook errors alone do not stop Pi.
		if (blocked(ctx)) ctx.abort();
	});
	pi.on("context_with_system", (_event, ctx) => {
		// before_agent_start runs before activeRun exists; enforce here too so triggerTurn kickoffs stop before provider stream.
		if (blocked(ctx)) {
			ctx.abort();
			throw new Error("PCC upgrade requires Notes (see notification).");
		}
		return undefined;
	});
	pi.on("session_before_compact", (_event, ctx) =>
		blocked(ctx) ? { cancel: true } : undefined,
	);
}
