import { createHash, randomBytes } from "node:crypto";
import {
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Runtime } from "psychoscript";

type SessionStore = Runtime.SessionStore;

const MAX_BLOB_BYTES = 128 * 1024 * 1024;
const SAFE_NAME_RE = /^[a-zA-Z0-9._-]{1,80}$/;

export interface NotebookMeta {
	pinned: string[];
	released: string[];
	storeKeys: string[];
	usedAllTools?: boolean;
	updatedAt: string;
}

/** Content-addressed disk-backed SessionStore for Psychoscript's unload/trim APIs. */
export class DiskSessionStore implements SessionStore {
	readonly dir: string;
	private readonly createdDirs = new Set<string>();
	private readonly knownKeys = new Set<string>();
	private writes = 0;
	private reads = 0;
	private bytesWritten = 0;

	constructor(dir: string) {
		this.dir = dir;
	}

	async put(bytes: Uint8Array): Promise<string> {
		if (bytes.byteLength > MAX_BLOB_BYTES) {
			throw new Error(
				`Psychoscript store blob exceeds limit (${bytes.byteLength} bytes)`,
			);
		}
		const key = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
		const filePath = this.blobPath(key);
		if (!this.knownKeys.has(key)) {
			await this.ensureDir(this.dir);
			try {
				await stat(filePath);
			} catch (error) {
				if (!isMissing(error)) throw error;
				await atomicWriteBytes(filePath, bytes);
				this.writes++;
				this.bytesWritten += bytes.byteLength;
			}
			this.knownKeys.add(key);
		}
		return key;
	}

	async get(key: string): Promise<Uint8Array> {
		if (!/^[a-f0-9]{16,64}$/.test(key)) {
			throw new Error(`Invalid Psychoscript store key: ${key}`);
		}
		const buf = await readFile(this.blobPath(key));
		this.reads++;
		this.knownKeys.add(key);
		return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
	}

	async clear(): Promise<void> {
		this.knownKeys.clear();
		this.createdDirs.clear();
		await rm(this.dir, { recursive: true, force: true });
	}

	stats(): {
		writes: number;
		reads: number;
		bytesWritten: number;
		keys: number;
	} {
		return {
			writes: this.writes,
			reads: this.reads,
			bytesWritten: this.bytesWritten,
			keys: this.knownKeys.size,
		};
	}

	private blobPath(key: string): string {
		return join(this.dir, `${key}.bin`);
	}

	private async ensureDir(dir: string): Promise<void> {
		if (this.createdDirs.has(dir)) return;
		await mkdir(dir, { recursive: true });
		this.createdDirs.add(dir);
	}
}

export class PsychoscriptNotebookStorage {
	readonly rootDir: string;
	readonly blobs: DiskSessionStore;
	private readonly sessionsDir: string;
	private readonly profilesDir: string;
	private readonly candidatesDir: string;

	constructor(agentDir: string, cwd: string, profile?: string) {
		const projectKey = createHash("sha256")
			.update(profile ? `${cwd}\0${profile}` : cwd)
			.digest("hex")
			.slice(0, 16);
		this.rootDir = join(agentDir, "psychoscript-notebook", projectKey);
		this.blobs = new DiskSessionStore(join(this.rootDir, "blobs"));
		this.sessionsDir = join(this.rootDir, "sessions");
		this.profilesDir = join(this.rootDir, "profiles");
		this.candidatesDir = join(this.rootDir, "candidates");
	}

	sessionCheckpointPath(sessionKey: string): string {
		return join(this.sessionsDir, safeKey(sessionKey), "checkpoint.snap");
	}

	sessionMetaPath(sessionKey: string): string {
		return join(this.sessionsDir, safeKey(sessionKey), "meta.json");
	}

	profilePath(name: string): string {
		assertSafeName(name, "profile");
		return join(this.profilesDir, `${name}.snap`);
	}

	candidatePath(name: string): string {
		assertSafeName(name, "candidate");
		return join(this.candidatesDir, `${name}.snap`);
	}

	async readCheckpoint(
		sessionKey: string,
	): Promise<{ bytes: Uint8Array; meta: NotebookMeta } | undefined> {
		const bytes = await readSnapshot(this.sessionCheckpointPath(sessionKey));
		if (!bytes) return undefined;
		const meta = await this.readMeta(sessionKey);
		return { bytes, meta };
	}

	async readMeta(
		sessionKey: string,
		action: "restore" | "load" = "restore",
	): Promise<NotebookMeta> {
		try {
			const raw = JSON.parse(
				await readFile(this.sessionMetaPath(sessionKey), "utf8"),
			) as Partial<NotebookMeta>;
			if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
				throw new SyntaxError("Invalid Psychoscript checkpoint metadata");
			}
			return {
				pinned: Array.isArray(raw.pinned)
					? raw.pinned.filter((v): v is string => typeof v === "string")
					: [],
				released: Array.isArray(raw.released)
					? raw.released.filter((v): v is string => typeof v === "string")
					: [],
				storeKeys: Array.isArray(raw.storeKeys)
					? raw.storeKeys.filter((v): v is string => typeof v === "string")
					: [],
				...(raw.usedAllTools === true ? { usedAllTools: true } : {}),
				updatedAt:
					typeof raw.updatedAt === "string"
						? raw.updatedAt
						: new Date().toISOString(),
			};
		} catch (error) {
			if (
				!isMissing(error) &&
				!(action === "load" && error instanceof SyntaxError)
			)
				throw error;
			return {
				pinned: [],
				released: [],
				storeKeys: [],
				updatedAt: new Date().toISOString(),
			};
		}
	}

	async writeCheckpoint(
		sessionKey: string,
		bytes: Uint8Array,
		meta: NotebookMeta,
	): Promise<void> {
		// Commit the snapshot last so a metadata write failure cannot replace it.
		await atomicWriteBytes(
			this.sessionMetaPath(sessionKey),
			Buffer.from(JSON.stringify(meta, null, 2)),
		);
		await atomicWriteBytes(this.sessionCheckpointPath(sessionKey), bytes);
	}

	async clearSession(sessionKey: string): Promise<void> {
		await rm(join(this.sessionsDir, safeKey(sessionKey)), {
			recursive: true,
			force: true,
		});
	}

	async writeProfile(name: string, bytes: Uint8Array): Promise<void> {
		await atomicWriteBytes(this.profilePath(name), bytes);
	}

	async readProfile(name: string): Promise<Uint8Array | undefined> {
		return readSnapshot(this.profilePath(name));
	}

	async writeCandidate(name: string, bytes: Uint8Array): Promise<void> {
		await atomicWriteBytes(this.candidatePath(name), bytes);
	}

	async readCandidate(name: string): Promise<Uint8Array | undefined> {
		return readSnapshot(this.candidatePath(name));
	}

	async listProfiles(): Promise<string[]> {
		return listSnapNames(this.profilesDir);
	}

	async listCandidates(): Promise<string[]> {
		return listSnapNames(this.candidatesDir);
	}
}

export function matchGlob(pattern: string, value: string): boolean {
	const escaped = pattern
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*/g, ".*")
		.replace(/\?/g, ".");
	return new RegExp(`^${escaped}$`, "i").test(value);
}

function safeKey(key: string): string {
	return createHash("sha256").update(key).digest("hex").slice(0, 24);
}

function assertSafeName(name: string, label: string): void {
	if (!SAFE_NAME_RE.test(name) || name === "." || name === "..") {
		throw new Error(`Invalid ${label} name: ${name}`);
	}
}

function isMissing(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readSnapshot(path: string): Promise<Uint8Array | undefined> {
	try {
		const buf = await readFile(path);
		return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
	} catch (error) {
		if (!isMissing(error)) throw error;
		return undefined;
	}
}

async function listSnapNames(dir: string): Promise<string[]> {
	try {
		const entries = await readdir(dir);
		return entries
			.filter((entry) => entry.endsWith(".snap"))
			.map((entry) => entry.slice(0, -5))
			.sort();
	} catch (error) {
		if (!isMissing(error)) throw error;
		return [];
	}
}

async function atomicWriteBytes(
	targetPath: string,
	bytes: Uint8Array,
): Promise<void> {
	await mkdir(dirname(targetPath), { recursive: true });
	const tmp = `${targetPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
	try {
		await writeFile(tmp, bytes);
		await rename(tmp, targetPath);
	} catch (error) {
		await rm(tmp, { force: true }).catch(() => undefined);
		throw error;
	}
}
