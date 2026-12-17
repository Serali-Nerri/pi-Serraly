import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { acquireDirectoryLock } from "./directory-lock.ts";

export const runImportCommand = promisify(execFile);

export interface CacheNpmImportOptions {
	verify?: ((manifestPath: string) => Promise<void> | void) | undefined;
	runCommand?:
		| ((
				file: string,
				args: string[],
				options: {
					cwd: string;
					timeout: number;
					maxBuffer: number;
					signal?: AbortSignal | undefined;
				},
		  ) => Promise<unknown>)
		| undefined;
}

type VerifyNpmInstall = NonNullable<CacheNpmImportOptions["verify"]>;

const verifiedNpmInstalls = new Map<
	string,
	{
		cwd: string;
		includeOptional: boolean;
		verifiedCallbacks: Set<VerifyNpmInstall>;
	}
>();

function recordVerifiedNpmInstall(
	cacheKey: string,
	cwd: string,
	includeOptional: boolean,
	verify: CacheNpmImportOptions["verify"],
	reusedExistingInstall: boolean,
): void {
	const previous = reusedExistingInstall
		? verifiedNpmInstalls.get(cacheKey)
		: undefined;
	const verifiedCallbacks = new Set(previous?.verifiedCallbacks);
	if (verify) verifiedCallbacks.add(verify);
	verifiedNpmInstalls.set(cacheKey, {
		cwd,
		includeOptional: Boolean(previous?.includeOptional || includeOptional),
		verifiedCallbacks,
	});
}
let cachedWindowsNpmCli: string | undefined;

export async function resolveWindowsNpmCli({
	execPath,
	env,
}: Pick<NodeJS.Process, "execPath" | "env">): Promise<string> {
	const useProcessCache = execPath === process.execPath && env === process.env;
	if (useProcessCache && cachedWindowsNpmCli) return cachedWindowsNpmCli;
	const fromNpm = env["npm_execpath"];
	const candidates =
		fromNpm &&
		isAbsolute(fromNpm) &&
		basename(fromNpm).toLowerCase() === "npm-cli.js"
			? [fromNpm]
			: [];
	// Official npm.cmd installs place the JS entry point beside the shim.
	// Run that entry point directly: execFile cannot launch a batch file.
	const appData = env["APPDATA"]?.replace(/^"(.*)"$/, "$1");
	for (const entry of [
		dirname(execPath),
		...(env["PATH"] ?? "").split(delimiter),
		...(appData ? [join(appData, "npm")] : []),
	]) {
		const directory = entry.replace(/^"(.*)"$/, "$1");
		if (isAbsolute(directory))
			candidates.push(
				join(directory, "node_modules", "npm", "bin", "npm-cli.js"),
			);
	}
	for (const candidate of new Set(candidates)) {
		const info = await stat(candidate).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
		});
		if (info?.isFile()) {
			if (useProcessCache) cachedWindowsNpmCli = candidate;
			return candidate;
		}
	}
	throw new Error(
		"npm not found. Install npm with Node.js or add its directory to PATH, then retry.",
	);
}

function parseExactNpmImport(specifier: string): {
	name: string;
	version: string;
	subpath: string;
} {
	const match =
		/^npm:((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)(\/[^\s?#]*)?$/.exec(
			specifier,
		);
	if (!match) throw new Error(`Use an exact-version npm import: ${specifier}`);
	return { name: match[1]!, version: match[2]!, subpath: match[3] ?? "" };
}

async function isAlreadyInstalled(
	cwd: string,
	name: string,
	version: string,
	identity: string,
	verify?: CacheNpmImportOptions["verify"],
): Promise<boolean> {
	const manifest = join(cwd, "node_modules", name, "package.json");
	const completed = join(cwd, ".installed");
	try {
		const [manifestText, marker] = await Promise.all([
			readFile(manifest, "utf8"),
			readFile(completed, "utf8"),
		]);
		if (marker !== identity) return false;
		const value: unknown = JSON.parse(manifestText);
		if (
			!value ||
			typeof value !== "object" ||
			!("version" in value) ||
			value.version !== version
		)
			return false;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT")
			return false;
		throw error;
	}
	if (verify) {
		try {
			await verify(manifest);
		} catch {
			return false;
		}
	}
	return true;
}

/** Approval belongs to the existing user/agent import contract, not an invented install-time prompt. */
export async function cacheExactNpmImport(
	specifier: string,
	cacheDir: string,
	signal?: AbortSignal,
	includeOptional = false,
	options?: CacheNpmImportOptions,
): Promise<{ cwd: string; bare: string }> {
	signal?.throwIfAborted();
	const { name, version, subpath } = parseExactNpmImport(specifier);
	const identity = `${name}@${version}`;
	const cacheKey = `${cacheDir}\0${identity}`;
	const cached = verifiedNpmInstalls.get(cacheKey);
	if (
		cached &&
		(!includeOptional || cached.includeOptional) &&
		(!options?.verify || cached.verifiedCallbacks.has(options.verify))
	) {
		return { cwd: cached.cwd, bare: `${name}${subpath}` };
	}

	const cwd = join(
		cacheDir,
		createHash("sha256").update(identity).digest("hex"),
	);
	// Exact-version installs are immutable once .installed is written; lock-free fast path.
	if (await isAlreadyInstalled(cwd, name, version, identity, options?.verify)) {
		recordVerifiedNpmInstall(
			cacheKey,
			cwd,
			includeOptional,
			options?.verify,
			true,
		);
		return { cwd, bare: `${name}${subpath}` };
	}

	await mkdir(cwd, { recursive: true, mode: 0o700 });
	const lock = await acquireDirectoryLock(`${cwd}.lock`, {
		waitMs: 180_000,
		staleMs: 60_000,
		pollMs: 100,
		signal,
	});
	try {
		const manifest = join(cwd, "node_modules", name, "package.json");
		const completed = join(cwd, ".installed");
		const installed = await isAlreadyInstalled(
			cwd,
			name,
			version,
			identity,
			options?.verify,
		);
		if (!installed) {
			await Promise.all([
				rm(join(cwd, "node_modules"), { recursive: true, force: true }),
				rm(join(cwd, "package-lock.json"), { force: true }),
				rm(completed, { force: true }),
			]);
			await writeFile(
				join(cwd, "package.json"),
				JSON.stringify({
					private: true,
					type: "module",
					dependencies: { [name]: version },
				}),
				{ mode: 0o600 },
			);
			const npmCli =
				!options?.runCommand && process.platform === "win32"
					? await resolveWindowsNpmCli(process)
					: undefined;
			try {
				await (options?.runCommand ?? runImportCommand)(
					npmCli
						? process.versions["bun"]
							? "node"
							: process.execPath
						: "npm",
					[
						...(npmCli ? [npmCli] : []),
						"install",
						"--ignore-scripts",
						...(includeOptional ? ["--include=optional"] : []),
						"--no-audit",
						"--no-fund",
						"--save-exact",
					],
					{ cwd, timeout: 120_000, maxBuffer: 1024 * 1024, signal },
				);
			} catch (error) {
				signal?.throwIfAborted();
				throw new Error(
					`Could not install ${identity} without lifecycle scripts. Check registry access. Packages needing install scripts are unavailable.`,
					{ cause: error },
				);
			}
			const value: unknown = JSON.parse(await readFile(manifest, "utf8"));
			if (
				!value ||
				typeof value !== "object" ||
				!("version" in value) ||
				value.version !== version
			)
				throw new Error(`Installed version does not match ${identity}`);
			// npm exits 0 even when optionalDependencies fail to download; verify before marking complete.
			await options?.verify?.(manifest);
			await writeFile(completed, identity, { mode: 0o600 });
		}
		recordVerifiedNpmInstall(
			cacheKey,
			cwd,
			includeOptional,
			options?.verify,
			installed,
		);
		return { cwd, bare: `${name}${subpath}` };
	} finally {
		await lock.release();
	}
}
