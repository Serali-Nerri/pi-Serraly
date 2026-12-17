import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	CONFIG_DIR_NAME,
	getAgentDir,
	getShellConfig,
	SettingsManager,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

export const CODEX_FALLBACK_SHELL = "/bin/bash";

export function isFishShell(shell: string | undefined): boolean {
	const name = shell?.replace(/\\/g, "/").split("/").pop()?.toLowerCase();
	return name === "fish";
}

export function getCodexRuntimeShell(shell: string | undefined): string {
	if (!shell) {
		return CODEX_FALLBACK_SHELL;
	}
	if (!isFishShell(shell)) return shell;
	return process.platform === "win32"
		? getShellConfig().shell
		: CODEX_FALLBACK_SHELL;
}

function getShellName(shell: string): string {
	return (
		shell.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ??
		shell.toLowerCase()
	);
}

export function getCodexShellArgs(
	shell: string,
	command: string,
	login: boolean,
): string[] {
	const name = getShellName(shell);
	if (name === "cmd" || name === "cmd.exe") {
		return ["/d", "/s", "/c", command];
	}
	if (
		name === "powershell" ||
		name === "powershell.exe" ||
		name === "pwsh" ||
		name === "pwsh.exe"
	) {
		return ["-NoLogo", "-NoProfile", "-Command", command];
	}
	return login ? ["-lc", command] : ["-c", command];
}

export function getDefaultCodexRuntimeShell(
	configuredShellPath?: string,
): string {
	if (configuredShellPath) {
		return getCodexRuntimeShell(getShellConfig(configuredShellPath).shell);
	}
	if (process.platform === "win32") {
		return getShellConfig().shell;
	}
	return getCodexRuntimeShell(process.env["SHELL"]);
}

const MAX_SHELL_PATH_CACHE_ENTRIES = 16;

interface CachedShellPath {
	globalStamp: string;
	projectStamp: string;
	shellPath: string | undefined;
}

const shellPathCache = new Map<string, CachedShellPath>();

function normalizeConfiguredPath(
	value: string | undefined,
): string | undefined {
	if (!value) return value;
	if (value === "~") return homedir();
	if (
		value.startsWith("~/") ||
		(process.platform === "win32" && value.startsWith("~\\"))
	)
		return join(homedir(), value.slice(2));
	if (/^file:\/\//.test(value)) return fileURLToPath(value);
	return value;
}

function settingsFileStamp(path: string): string | undefined {
	try {
		const stats = statSync(path);
		return `${stats.mtimeMs}:${stats.size}:${stats.ino}:${stats.ctimeMs}`;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | undefined)?.code;
		if (code === "ENOENT" || code === "ENOTDIR") return "missing";
		return undefined;
	}
}

export function getPiCodexRuntimeShell(
	ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
	agentDir?: string,
): string {
	const configuredShellPath = getPiConfiguredShellPath(ctx, agentDir);
	try {
		return getDefaultCodexRuntimeShell(configuredShellPath);
	} catch {
		return getCodexRuntimeShell(configuredShellPath ?? process.env["SHELL"]);
	}
}

export function getPiConfiguredShellPath(
	ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
	agentDir = getAgentDir(),
): string | undefined {
	const projectTrusted = ctx.isProjectTrusted();
	const resolvedAgentDir = resolve(
		normalizeConfiguredPath(agentDir) ?? agentDir,
	);
	const resolvedCwd = resolve(normalizeConfiguredPath(ctx.cwd) ?? ctx.cwd);
	const globalPath = join(resolvedAgentDir, "settings.json");
	const projectPath = projectTrusted
		? join(resolvedCwd, CONFIG_DIR_NAME, "settings.json")
		: undefined;
	const globalStamp = settingsFileStamp(globalPath);
	const projectStamp = projectPath ? settingsFileStamp(projectPath) : "none";
	const cacheKey = `${globalPath}\0${projectPath ?? ""}\0${projectTrusted ? "1" : "0"}`;
	if (globalStamp !== undefined && projectStamp !== undefined) {
		const cached = shellPathCache.get(cacheKey);
		if (
			cached &&
			cached.globalStamp === globalStamp &&
			cached.projectStamp === projectStamp
		) {
			return cached.shellPath;
		}
	}
	const settings = SettingsManager.create(ctx.cwd, agentDir, {
		projectTrusted,
	});
	const shellPath = settings.getShellPath();
	if (settings.drainErrors().length > 0) return shellPath;
	if (globalStamp !== undefined && projectStamp !== undefined) {
		shellPathCache.delete(cacheKey);
		shellPathCache.set(cacheKey, { globalStamp, projectStamp, shellPath });
		if (shellPathCache.size > MAX_SHELL_PATH_CACHE_ENTRIES) {
			const oldest = shellPathCache.keys().next().value;
			if (oldest !== undefined) shellPathCache.delete(oldest);
		}
	}
	return shellPath;
}
