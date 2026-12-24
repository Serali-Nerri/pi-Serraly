import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../", import.meta.url));
const networkGuard = new URL("./network-guard.mjs", import.meta.url).href;

export function requireNode(version = process.versions.node) {
	const parts = version.split(".").map(Number);
	const [major, minor, patch] = parts;
	if (
		parts.length !== 3 ||
		parts.some((part) => !Number.isInteger(part)) ||
		major < 26 ||
		(major === 26 && (minor < 15 || (minor === 15 && patch < 1)))
	) {
		throw new Error("Node >=26.15.1 is required");
	}
}

const workspacePrefixes = {
	"pi/extensions": "pi-",
	"pi/bundles": "pi-",
	"roam/plugins": "pi-roam-",
	skills: "pi-",
};
export const workspaceGlobs = Object.keys(workspacePrefixes).map(
	(dir) => dir + "/*",
);

export const standaloneNpm = new Set([
	"@howaboua/pi-mcp",
	"@howaboua/pi-codex-web-run",
]);

export function isBundlePin(name) {
	return !name.startsWith("@howaboua/pi-roam-") && !standaloneNpm.has(name);
}

export async function packages(directory = root) {
	const result = [];
	for (const [parent, prefix] of Object.entries(workspacePrefixes)) {
		const entries = await readdir(join(directory, parent), {
			withFileTypes: true,
		});
		for (const entry of entries) {
			if (
				!entry.isDirectory() ||
				entry.name.startsWith(".") ||
				entry.name === "node_modules"
			)
				continue;
			const relativeDir = parent + "/" + entry.name;
			const dir = join(directory, relativeDir);
			const manifest = JSON.parse(
				await readFile(join(dir, "package.json"), "utf8"),
			);
			const name = prefix + entry.name;
			if (
				manifest.name !== "@thelya/" + name ||
				manifest.repository?.directory !== relativeDir
			)
				throw new Error(
					relativeDir +
						"/package.json: expected @thelya/" +
						name +
						" and matching repository.directory",
				);
			result.push({ name, directory: dir, relativeDir, manifest });
		}
	}
	return result.sort((a, b) => a.name.localeCompare(b.name));
}

export function readEnv(env, name) {
	return (
		env[name] ??
		Object.entries(env).find(
			([key]) => key.toLowerCase() === name.toLowerCase(),
		)?.[1]
	);
}

export async function resolveWindowsNpmCli({
	execPath = process.execPath,
	env = process.env,
	pathImpl = path,
} = {}) {
	const unquote = (entry) => entry?.replace(/^"(.*)"$/, "$1");
	const fromNpm = unquote(readEnv(env, "npm_execpath"));
	const candidates =
		fromNpm &&
		pathImpl.isAbsolute(fromNpm) &&
		pathImpl.basename(fromNpm).toLowerCase() === "npm-cli.js"
			? [fromNpm]
			: [];
	const appData = unquote(readEnv(env, "APPDATA"));
	const searchPath = readEnv(env, "PATH") ?? "";
	const entries = [];
	let quoted = false;
	let start = 0;
	for (let index = 0; index < searchPath.length; index++) {
		const char = searchPath[index];
		if (char === '"') quoted = !quoted;
		else if (char === pathImpl.delimiter && !quoted) {
			entries.push(searchPath.slice(start, index));
			start = index + 1;
		}
	}
	entries.push(searchPath.slice(start));
	for (const entry of [
		pathImpl.dirname(execPath),
		...entries,
		...(appData ? [pathImpl.join(appData, "npm")] : []),
	]) {
		const directory = unquote(entry);
		if (pathImpl.isAbsolute(directory))
			candidates.push(
				pathImpl.join(directory, "node_modules", "npm", "bin", "npm-cli.js"),
			);
	}
	for (const candidate of new Set(candidates)) {
		const info = await stat(candidate).catch((error) => {
			if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
		});
		if (info?.isFile()) return candidate;
	}
	throw new Error(
		"npm not found. Install npm with Node.js or add its directory to PATH, then retry.",
	);
}

export async function resolveNpmCommand(
	args,
	{
		platform = process.platform,
		execPath = process.execPath,
		env = process.env,
		pathImpl,
	} = {},
) {
	if (platform === "win32") {
		// Windows cannot spawn npm.cmd without a shell. Run its JS entry point directly.
		const npmCli = await resolveWindowsNpmCli({
			execPath,
			env,
			pathImpl: pathImpl ?? path.win32,
		});
		return { command: execPath, args: [npmCli, ...args] };
	}
	return { command: "npm", args: [...args] };
}

/** A command owns its temporary home and process group, including failure paths. */
export async function runIsolated(
	command,
	args,
	{ cwd = root, env = {}, timeoutMs = 120_000, echo = false } = {},
) {
	requireNode();
	const home = await mkdtemp(join(tmpdir(), "pi-serraly-"));
	for (const directory of [
		"agent",
		"config",
		"cache",
		"data",
		"state",
		"tmp",
		"work",
	]) {
		await mkdir(join(home, directory));
	}
	const log = join(home, "network-denied.log");
	try {
		const { timedOut, ...result } = await new Promise((resolve, reject) => {
			const child = spawn(command, args, {
				cwd,
				detached: process.platform !== "win32",
				stdio: ["ignore", "pipe", "pipe"],
				env: {
					PATH:
						process.env.PATH ?? `${dirname(process.execPath)}:/usr/bin:/bin`,
					LANG: "C.UTF-8",
					TERM: "xterm-256color",
					COLORTERM: "truecolor",
					HOME: home,
					XDG_CONFIG_HOME: join(home, "config"),
					XDG_CACHE_HOME: join(home, "cache"),
					XDG_DATA_HOME: join(home, "data"),
					XDG_STATE_HOME: join(home, "state"),
					PI_CODING_AGENT_DIR: join(home, "agent"),
					TMPDIR: join(home, "tmp"),
					PI_OFFLINE: "1",
					PI_SKIP_VERSION_CHECK: "1",
					PI_TELEMETRY: "0",
					GIT_CONFIG_GLOBAL: "/dev/null",
					GIT_CONFIG_NOSYSTEM: "1",
					npm_config_cache: join(home, "cache", "npm"),
					npm_config_userconfig: join(home, "npmrc"),
					npm_config_globalconfig: join(home, "npmrc-global"),
					npm_config_offline: "true",
					npm_config_ignore_scripts: "true",
					npm_config_audit: "false",
					npm_config_fund: "false",
					npm_config_update_notifier: "false",
					...env,
					NODE_OPTIONS: `--import=${networkGuard}`,
					PI_SERRALY_NETWORK_LOG: log,
				},
			});
			let stdout = "",
				stderr = "",
				timedOut = false;
			const kill = () => {
				if (!child.pid) return;
				try {
					process.kill(
						process.platform === "win32" ? child.pid : -child.pid,
						"SIGKILL",
					);
				} catch (error) {
					if (error.code !== "ESRCH") throw error;
				}
			};
			const timer = setTimeout(() => {
				timedOut = true;
				kill();
			}, timeoutMs);
			child.stdout.on("data", (chunk) => {
				stdout += chunk;
				if (echo) process.stdout.write(chunk);
			});
			child.stderr.on("data", (chunk) => {
				stderr += chunk;
				if (echo) process.stderr.write(chunk);
			});
			child.once("error", (error) => {
				clearTimeout(timer);
				reject(error);
			});
			child.once("close", (code, signal) => {
				clearTimeout(timer);
				kill(); // Reap any descendants that outlived a successful parent too.
				resolve({ code, signal, stdout, stderr, timedOut });
			});
		});
		const output = `\n${result.stderr}\n${result.stdout}`;
		const bufferedOutput = echo ? "" : output;
		if (timedOut)
			throw new Error(
				`${command} timed out after ${timeoutMs}ms${bufferedOutput}`,
			);
		let denied = "";
		try {
			denied = await readFile(log, "utf8");
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		if (denied)
			throw new Error(`Network access denied:\n${denied}${bufferedOutput}`);
		if (result.code !== 0)
			throw new Error(
				`${command} exited ${result.code ?? result.signal}${output}`,
			);
		return result;
	} finally {
		await rm(home, { recursive: true, force: true });
	}
}
