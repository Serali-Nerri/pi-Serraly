import { readFileSync, statSync } from "node:fs";
import {
	cp,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyActiveModeToProfile, resolveActiveMode } from "./modes/state.js";

const PROFILE_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const AGENT_DIRECTORY =
	process.env["PI_CODING_AGENT_DIR"] ?? join(homedir(), ".pi", "agent");
const PROFILES_ROOT = join(AGENT_DIRECTORY, "shepherdr");
const PROFILES_DIRECTORY = join(PROFILES_ROOT, "profiles");
const PROFILE_INSTALL_MARKER = join(PROFILES_ROOT, ".profiles-initialized");
const BUNDLED_PROFILES_DIRECTORY = fileURLToPath(
	new URL("../profiles", import.meta.url),
);

export interface AgentProfile {
	accepts: string[];
	blocking?: boolean;
	description: string;
	model: string;
	name: string;
	piArgs: string[];
	prepare?: string;
	prompt?: string;
	shareContext?: boolean;
	thinking: string;
}

interface ProfilePreparationInput {
	base?: string;
	cwd: string;
	message: string;
}

type ProfilePreparationContext = ProfilePreparationInput & { local: boolean };

interface ProfileFile {
	accepts?: unknown;
	blocking?: unknown;
	description?: unknown;
	model?: unknown;
	pi_args?: unknown;
	prepare?: unknown;
	prompt?: unknown;
	share_context?: unknown;
	thinking?: unknown;
}

function stringArray(value: unknown, field: string): string[] {
	if (
		!Array.isArray(value) ||
		value.some((item) => typeof item !== "string" || item.length === 0)
	) {
		throw new Error(`${field} must be an array of non-empty strings`);
	}
	return value;
}

function optionalString(value: unknown, field: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${field} must be a non-empty string`);
	}
	return value.trim();
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "boolean") throw new Error(`${field} must be a boolean`);
	return value;
}

interface CachedProfileFile {
	mtimeMs: number;
	size: number;
	parsed: ProfileFile;
}

interface CachedProfile {
	profileMtimeMs: number;
	profileSize: number;
	promptPath: string | undefined;
	promptMtimeMs: number | undefined;
	promptSize: number | undefined;
	preparePath: string | undefined;
	prepareMtimeMs: number | undefined;
	prepareSize: number | undefined;
	profile: AgentProfile;
}

const profileFileCache = new Map<string, CachedProfileFile>();
const profileCache = new Map<string, CachedProfile>();

function parseProfileJson(name: string, raw: string): ProfileFile {
	let parsed: ProfileFile;
	try {
		parsed = JSON.parse(raw) as ProfileFile;
	} catch (error) {
		throw new Error(
			`invalid ${name} profile: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`${name} profile must be an object`);
	}
	const allowed = new Set([
		"accepts",
		"blocking",
		"description",
		"model",
		"pi_args",
		"prepare",
		"prompt",
		"share_context",
		"thinking",
	]);
	const unknown = Object.keys(parsed).filter((key) => !allowed.has(key));
	if (unknown.length > 0) {
		throw new Error(`unknown ${name} profile field(s): ${unknown.join(", ")}`);
	}
	return parsed;
}

function readProfileFile(name: string, directory: string): ProfileFile {
	const path = join(directory, "profile.json");
	let metadata;
	try {
		metadata = statSync(path);
	} catch (error) {
		profileFileCache.delete(path);
		throw new Error(
			`invalid ${name} profile: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const cached = profileFileCache.get(path);
	if (
		cached &&
		cached.mtimeMs === metadata.mtimeMs &&
		cached.size === metadata.size
	) {
		return cached.parsed;
	}
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		profileFileCache.delete(path);
		throw new Error(
			`invalid ${name} profile: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const parsed = parseProfileJson(name, raw);
	profileFileCache.set(path, {
		mtimeMs: metadata.mtimeMs,
		size: metadata.size,
		parsed,
	});
	return parsed;
}

function cloneProfile(profile: AgentProfile): AgentProfile {
	return {
		...profile,
		accepts: [...profile.accepts],
		piArgs: [...profile.piArgs],
	};
}

// PCC wait classification is synchronous; stat mtimeMs keeps policy live.
export function loadAgentProfileBlocking(name: string): boolean | undefined {
	if (!PROFILE_NAME.test(name))
		throw new Error(`invalid agent profile: ${name}`);
	const parsed = readProfileFile(name, join(PROFILES_DIRECTORY, name));
	return optionalBoolean(parsed.blocking, `${name}.blocking`);
}

async function readProfile(
	name: string,
	directory: string,
): Promise<AgentProfile> {
	const path = join(directory, "profile.json");
	let profileStat;
	try {
		profileStat = await stat(path);
	} catch (error) {
		profileCache.delete(directory);
		profileFileCache.delete(path);
		throw new Error(
			`invalid ${name} profile: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const cached = profileCache.get(directory);
	if (
		cached &&
		cached.profileMtimeMs === profileStat.mtimeMs &&
		cached.profileSize === profileStat.size
	) {
		let valid = true;
		if (cached.promptPath) {
			try {
				const promptStat = await stat(cached.promptPath);
				if (
					!promptStat.isFile() ||
					promptStat.mtimeMs !== cached.promptMtimeMs ||
					promptStat.size !== cached.promptSize
				) {
					valid = false;
				}
			} catch {
				valid = false;
			}
		}
		if (valid && cached.preparePath) {
			try {
				const prepareStat = await stat(cached.preparePath);
				if (
					!prepareStat.isFile() ||
					prepareStat.mtimeMs !== cached.prepareMtimeMs ||
					prepareStat.size !== cached.prepareSize
				) {
					valid = false;
				}
			} catch {
				valid = false;
			}
		}
		if (valid) return cloneProfile(cached.profile);
	}

	let parsed: ProfileFile;
	const cachedFile = profileFileCache.get(path);
	if (
		cachedFile &&
		cachedFile.mtimeMs === profileStat.mtimeMs &&
		cachedFile.size === profileStat.size
	) {
		parsed = cachedFile.parsed;
	} else {
		let raw: string;
		try {
			raw = await readFile(path, "utf8");
		} catch (error) {
			profileCache.delete(directory);
			profileFileCache.delete(path);
			throw new Error(
				`invalid ${name} profile: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		parsed = parseProfileJson(name, raw);
		profileFileCache.set(path, {
			mtimeMs: profileStat.mtimeMs,
			size: profileStat.size,
			parsed,
		});
	}
	const blocking = optionalBoolean(parsed.blocking, `${name}.blocking`);
	const shareContext = optionalBoolean(
		parsed.share_context,
		`${name}.share_context`,
	);
	const description = optionalString(parsed.description, `${name}.description`);
	if (!description) throw new Error(`${name}.description is required`);
	const model = optionalString(parsed.model, `${name}.model`);
	if (!model) throw new Error(`${name}.model is required`);
	const thinking = optionalString(parsed.thinking, `${name}.thinking`);
	if (!thinking) throw new Error(`${name}.thinking is required`);
	const promptPath = optionalString(parsed.prompt, `${name}.prompt`);
	const preparePath = optionalString(parsed.prepare, `${name}.prepare`);
	const resolvedPromptPath = promptPath
		? resolve(directory, promptPath)
		: undefined;
	const prepare = preparePath ? resolve(directory, preparePath) : undefined;
	const promptStat = resolvedPromptPath
		? await stat(resolvedPromptPath)
		: undefined;
	if (promptStat && !promptStat.isFile()) {
		profileCache.delete(directory);
		throw new Error(`${name}.prompt is not a file`);
	}
	const prepareStat = prepare ? await stat(prepare) : undefined;
	if (prepareStat && !prepareStat.isFile()) {
		profileCache.delete(directory);
		throw new Error(`${name}.prepare is not a file`);
	}
	const profile: AgentProfile = {
		name,
		description,
		model,
		thinking,
		...(blocking === undefined ? {} : { blocking }),
		...(shareContext === undefined ? {} : { shareContext }),
		accepts: parsed.accepts
			? stringArray(parsed.accepts, `${name}.accepts`)
			: [],
		piArgs: parsed.pi_args
			? stringArray(parsed.pi_args, `${name}.pi_args`)
			: [],
		...(resolvedPromptPath
			? {
					prompt: await readFile(resolvedPromptPath, "utf8"),
				}
			: {}),
		...(prepare ? { prepare } : {}),
	};
	profileCache.set(directory, {
		profileMtimeMs: profileStat.mtimeMs,
		profileSize: profileStat.size,
		promptPath: resolvedPromptPath,
		promptMtimeMs: promptStat?.mtimeMs,
		promptSize: promptStat?.size,
		preparePath: prepare,
		prepareMtimeMs: prepareStat?.mtimeMs,
		prepareSize: prepareStat?.size,
		profile,
	});
	return cloneProfile(profile);
}

function hasCode(error: unknown, ...codes: string[]): boolean {
	return (
		error instanceof Error &&
		"code" in error &&
		typeof error.code === "string" &&
		codes.includes(error.code)
	);
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch (error) {
		if (hasCode(error, "ENOENT")) return false;
		throw error;
	}
}

async function installProfile(name: string): Promise<void> {
	const target = join(PROFILES_DIRECTORY, name);
	if (await exists(target)) return;
	const stagingRoot = await mkdtemp(join(PROFILES_ROOT, `.${name}-`));
	const staging = join(stagingRoot, name);
	try {
		await cp(join(BUNDLED_PROFILES_DIRECTORY, name), staging, {
			errorOnExist: true,
			force: false,
			recursive: true,
		});
		try {
			await rename(staging, target);
		} catch (error) {
			if (!hasCode(error, "EEXIST", "ENOTEMPTY")) throw error;
		}
	} finally {
		await rm(stagingRoot, { force: true, recursive: true });
	}
}

export async function installAgentProfiles(): Promise<void> {
	if (await exists(PROFILE_INSTALL_MARKER)) return;
	await mkdir(PROFILES_DIRECTORY, { mode: 0o700, recursive: true });
	const entries = await readdir(BUNDLED_PROFILES_DIRECTORY, {
		withFileTypes: true,
	});
	for (const entry of entries.sort((left, right) =>
		left.name.localeCompare(right.name),
	)) {
		if (!entry.isDirectory()) continue;
		if (!PROFILE_NAME.test(entry.name)) {
			throw new Error(`invalid bundled agent profile: ${entry.name}`);
		}
		await installProfile(entry.name);
	}
	try {
		await writeFile(PROFILE_INSTALL_MARKER, "1\n", {
			flag: "wx",
			mode: 0o600,
		});
	} catch (error) {
		if (!hasCode(error, "EEXIST")) throw error;
	}
}

export async function loadAgentProfiles(
	options: {
		includeModeOverlay?: boolean;
	} = {},
): Promise<Map<string, AgentProfile>> {
	const includeModeOverlay = options.includeModeOverlay ?? true;
	const activeMode = includeModeOverlay
		? resolveActiveMode(AGENT_DIRECTORY)
		: undefined;
	const profiles = new Map<string, AgentProfile>();
	let entries;
	try {
		entries = await readdir(PROFILES_DIRECTORY, { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return profiles;
		throw error;
	}
	for (const entry of entries.sort((left, right) =>
		left.name.localeCompare(right.name),
	)) {
		if (!entry.isDirectory()) continue;
		if (!PROFILE_NAME.test(entry.name)) {
			throw new Error(`invalid agent profile directory: ${entry.name}`);
		}
		const loaded = await readProfile(
			entry.name,
			join(PROFILES_DIRECTORY, entry.name),
		);
		profiles.set(
			entry.name,
			includeModeOverlay
				? applyActiveModeToProfile(loaded, activeMode)
				: loaded,
		);
	}
	return profiles;
}

export function profileAgentArgs(profile: AgentProfile): string[] {
	return [
		"--model",
		profile.model,
		"--thinking",
		profile.thinking,
		...profile.piArgs,
	];
}

export async function prepareProfileMessage(
	profile: AgentProfile,
	input: ProfilePreparationInput,
	options: { targetLocal?: boolean } = {},
): Promise<string> {
	if (input.base && !profile.accepts.includes("base")) {
		throw new Error(`base is not supported by ${profile.name}`);
	}
	if (profile.prepare) {
		const metadata = await stat(profile.prepare);
		const module = (await import(
			`${pathToFileURL(profile.prepare).href}?mtime=${metadata.mtimeMs}`
		)) as { prepare?: (value: ProfilePreparationContext) => unknown };
		if (typeof module.prepare !== "function") {
			throw new Error(`${profile.name}.prepare must export prepare()`);
		}
		const prepared = await module.prepare({
			...input,
			local: options.targetLocal !== false,
		});
		if (typeof prepared !== "string" || prepared.trim().length === 0) {
			throw new Error(`${profile.name}.prepare must return a non-empty string`);
		}
		return prepared;
	}
	return input.base
		? `Review base: ${input.base}\n\n${input.message}`
		: input.message;
}
