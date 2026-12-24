import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { AgentProfile } from "../profiles.js";
import {
	activeModeStatePath,
	type ModeDefinition,
	type ModeTarget,
	modesConfigPath,
	readModesConfig,
	resolveProfileTarget,
	shepherdrAgentDir,
} from "./config.js";

export interface ActiveModeState {
	mode: string;
	providers?: Record<string, string>;
}

export interface ResolvedActiveMode {
	name: string;
	definition: ModeDefinition;
	providers: Record<string, string>;
	overrides: Record<string, string>;
	label: string;
}

function detectIndent(raw: string): string {
	const match = raw.match(/\n([ \t]+)"/);
	return match?.[1] ?? "  ";
}

function writeJsonPreservingSymlink(filePath: string, content: string): void {
	const realPath = existsSync(filePath) ? realpathSync(filePath) : filePath;
	const dir = dirname(realPath);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const mode = existsSync(realPath) ? statSync(realPath).mode & 0o777 : 0o600;
	const tmpPath = join(
		dir,
		`.${basename(realPath)}.shepherdr-mode.${process.pid}.${Date.now()}.tmp`,
	);
	try {
		writeFileSync(tmpPath, content, { encoding: "utf8", mode });
		chmodSync(tmpPath, mode);
		renameSync(tmpPath, realPath);
	} catch (error) {
		try {
			if (existsSync(tmpPath)) unlinkSync(tmpPath);
		} catch {
			// Ignore cleanup failure
		}
		throw error;
	}
}

export function formatModeLabel(
	name: string,
	overrides: Record<string, string> = {},
): string {
	const entries = Object.entries(overrides).sort(([a], [b]) =>
		a.localeCompare(b),
	);
	if (entries.length === 0) return name;
	return `${name} (${entries.map(([k, v]) => `${k}=${v}`).join(", ")})`;
}

export function readActiveModeState(
	agentDir?: string,
): ActiveModeState | undefined {
	const path = activeModeStatePath(agentDir);
	if (!existsSync(path)) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
	} catch (error) {
		throw new Error(
			`invalid ${path}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`${path} must contain a JSON object`);
	}
	const record = parsed as Record<string, unknown>;
	const mode = record["mode"];
	if (typeof mode !== "string" || !mode.trim()) {
		throw new Error(`${path}.mode must be a non-empty string`);
	}
	const rawProviders = record["providers"];
	let providers: Record<string, string> | undefined;
	if (rawProviders !== undefined) {
		if (
			!rawProviders ||
			typeof rawProviders !== "object" ||
			Array.isArray(rawProviders)
		) {
			throw new Error(`${path}.providers must be an object`);
		}
		providers = {};
		for (const [alias, provider] of Object.entries(rawProviders)) {
			if (typeof provider !== "string" || !provider.trim()) {
				throw new Error(
					`${path}.providers.${alias} must be a non-empty string`,
				);
			}
			providers[alias.toLowerCase()] = provider.trim();
		}
	}
	return {
		mode: mode.trim().toLowerCase(),
		...(providers && Object.keys(providers).length > 0 ? { providers } : {}),
	};
}

export function writeActiveModeState(
	state: ActiveModeState,
	agentDir?: string,
): void {
	const payload: ActiveModeState = {
		mode: state.mode.trim().toLowerCase(),
		...(state.providers && Object.keys(state.providers).length > 0
			? { providers: state.providers }
			: {}),
	};
	writeJsonPreservingSymlink(
		activeModeStatePath(agentDir),
		`${JSON.stringify(payload, null, 2)}\n`,
	);
}

export function clearActiveModeState(agentDir?: string): boolean {
	const path = activeModeStatePath(agentDir);
	if (!existsSync(path)) return false;
	unlinkSync(path);
	return true;
}

export function readDefaultModelSettings(
	agentDir?: string,
): { provider: string; model: string; reasoning: string } | undefined {
	const settingsPath = join(shepherdrAgentDir(agentDir), "settings.json");
	if (!existsSync(settingsPath)) return undefined;
	try {
		const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return undefined;
		}
		const data = parsed as Record<string, unknown>;
		if (
			typeof data["defaultProvider"] === "string" &&
			typeof data["defaultModel"] === "string" &&
			typeof data["defaultThinkingLevel"] === "string"
		) {
			return {
				provider: data["defaultProvider"],
				model: data["defaultModel"],
				reasoning: data["defaultThinkingLevel"],
			};
		}
	} catch {
		return undefined;
	}
	return undefined;
}

export function writeDefaultModelSettings(
	target: ModeTarget,
	agentDir?: string,
): void {
	const settingsPath = join(shepherdrAgentDir(agentDir), "settings.json");
	let raw = "";
	let data: Record<string, unknown> = {};
	if (existsSync(settingsPath)) {
		raw = readFileSync(settingsPath, "utf8");
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error(`${settingsPath} must contain a JSON object`);
		}
		data = parsed as Record<string, unknown>;
	}
	const indent = raw ? detectIndent(raw) : "  ";
	const changed =
		data["defaultProvider"] !== target.provider ||
		data["defaultModel"] !== target.model ||
		data["defaultThinkingLevel"] !== target.reasoning;
	if (!changed && existsSync(settingsPath)) return;
	data["defaultProvider"] = target.provider;
	data["defaultModel"] = target.model;
	data["defaultThinkingLevel"] = target.reasoning;
	writeJsonPreservingSymlink(
		settingsPath,
		`${JSON.stringify(data, null, indent)}\n`,
	);
}

export function resolveActiveMode(
	agentDir?: string,
): ResolvedActiveMode | undefined {
	const active = readActiveModeState(agentDir);
	if (!active) return undefined;
	const config = readModesConfig(agentDir);
	if (!config) {
		throw new Error(
			`Active mode ${JSON.stringify(active.mode)} requires ${modesConfigPath(agentDir)}. Run /mode off or restore modes.json.`,
		);
	}
	const definition = config.modes[active.mode];
	if (!definition) {
		throw new Error(
			`Active mode ${JSON.stringify(active.mode)} is not defined in ${modesConfigPath(agentDir)}. Run /mode off or update modes.json.`,
		);
	}
	const overrides = active.providers ?? {};
	return {
		name: active.mode,
		definition,
		providers: config.providers,
		overrides,
		label: formatModeLabel(active.mode, overrides),
	};
}

export function applyActiveModeToProfile(
	profile: AgentProfile,
	active: ResolvedActiveMode | undefined,
): AgentProfile {
	if (!active) return profile;
	const target = resolveProfileTarget(
		active.definition,
		profile.name,
		active.providers,
		active.overrides,
	);
	if (!target) return profile;
	return {
		...profile,
		model: `${target.provider}/${target.model}`,
		thinking: target.reasoning,
	};
}
