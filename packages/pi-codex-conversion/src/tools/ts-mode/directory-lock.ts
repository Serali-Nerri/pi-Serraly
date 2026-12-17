import { randomUUID } from "node:crypto";
import {
	lstat,
	mkdir,
	readdir,
	readFile,
	rmdir,
	unlink,
	utimes,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const OWNER_SUFFIX = ".owner";
const inProcessQueues = new Map<string, Promise<void>>();

export interface DirectoryLock {
	release(): Promise<void>;
}

export async function acquireDirectoryLock(
	path: string,
	options: {
		waitMs: number;
		staleMs: number;
		pollMs: number;
		signal?: AbortSignal | undefined;
	},
): Promise<DirectoryLock> {
	const deadline = Date.now() + options.waitMs;
	const previous = inProcessQueues.get(path);
	let releaseInProcess!: () => void;
	const current = new Promise<void>((resolve) => {
		releaseInProcess = resolve;
	});
	inProcessQueues.set(path, current);

	const finalizeQueue = (): void => {
		if (inProcessQueues.get(path) === current) inProcessQueues.delete(path);
		releaseInProcess();
	};

	try {
		if (previous) await waitForTurn(previous, deadline, path, options.signal);
		const owner = `${process.pid}-${randomUUID()}${OWNER_SUFFIX}`;
		while (Date.now() < deadline) {
			options.signal?.throwIfAborted();
			try {
				await mkdir(path);
			} catch (error) {
				if (!isAlreadyExists(error)) throw error;
				await reclaimStaleDirectoryLock(path, options.staleMs);
				const remaining = deadline - Date.now();
				if (remaining <= 0) break;
				await delay(
					Math.min(options.pollMs, remaining),
					undefined,
					options.signal ? { signal: options.signal } : undefined,
				);
				continue;
			}
			try {
				const ownerPath = join(path, owner);
				await writeFile(ownerPath, `${process.pid}\n${Date.now()}\n`, {
					mode: 0o600,
				});
				const heartbeat = setInterval(
					() => void refreshOwner(path, ownerPath),
					Math.max(1, Math.floor(options.staleMs / 3)),
				);
				heartbeat.unref();
				let released: Promise<void> | undefined;
				return {
					release: () =>
						(released ??= (async () => {
							clearInterval(heartbeat);
							try {
								await releaseDirectoryLock(path, owner);
							} finally {
								finalizeQueue();
							}
						})()),
				};
			} catch (error) {
				await releaseDirectoryLock(path, owner);
				throw error;
			}
		}
		throw new Error(`timed out waiting for lock: ${path}`);
	} catch (error) {
		finalizeQueue();
		throw error;
	}
}

async function waitForTurn(
	previous: Promise<void>,
	deadline: number,
	path: string,
	signal?: AbortSignal,
): Promise<void> {
	signal?.throwIfAborted();
	const remaining = deadline - Date.now();
	if (remaining <= 0) throw new Error(`timed out waiting for lock: ${path}`);
	const timer = new AbortController();
	const onAbort = () => timer.abort();
	signal?.addEventListener("abort", onAbort, { once: true });
	try {
		await Promise.race([
			previous,
			delay(remaining, undefined, { signal: timer.signal }).then(() => {
				throw new Error(`timed out waiting for lock: ${path}`);
			}),
		]);
		signal?.throwIfAborted();
	} finally {
		signal?.removeEventListener("abort", onAbort);
		timer.abort();
	}
}

async function reclaimStaleDirectoryLock(
	path: string,
	staleMs: number,
): Promise<void> {
	try {
		const stat = await lstat(path);
		if (Date.now() - stat.mtimeMs <= staleMs) return;
		if (!stat.isDirectory()) {
			await unlink(path).catch(() => {});
			return;
		}
		const observedOwners = (await readdir(path)).filter((name) =>
			name.endsWith(OWNER_SUFFIX),
		);
		for (const owner of observedOwners) {
			if (await ownerIsFreshOrLive(join(path, owner), staleMs)) return;
		}
		for (const owner of observedOwners) {
			await unlink(join(path, owner)).catch(() => {});
		}
		await rmdir(path).catch(() => {});
	} catch {}
}

async function refreshOwner(dirPath: string, ownerPath: string): Promise<void> {
	const now = new Date();
	await Promise.allSettled([
		utimes(ownerPath, now, now),
		utimes(dirPath, now, now),
	]);
}

async function ownerIsFreshOrLive(
	path: string,
	staleMs: number,
): Promise<boolean> {
	try {
		if (Date.now() - (await lstat(path)).mtimeMs <= staleMs) return true;
		const pid = Number.parseInt(
			(await readFile(path, "utf8")).split("\n", 1)[0]!,
			10,
		);
		if (!Number.isSafeInteger(pid) || pid <= 0) return false;
		try {
			process.kill(pid, 0);
			return true;
		} catch (error) {
			return (
				error instanceof Error && "code" in error && error.code === "EPERM"
			);
		}
	} catch {
		return false;
	}
}

async function releaseDirectoryLock(
	path: string,
	owner: string,
): Promise<void> {
	// Release only our owner file. Never recursively remove a lock directory.
	await unlink(join(path, owner)).catch(() => {});
	await rmdir(path).catch(() => {});
}

function isAlreadyExists(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "EEXIST";
}
