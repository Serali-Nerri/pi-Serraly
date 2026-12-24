import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Runtime } from "psychoscript";

const MAX_BLOB_BYTES = 128 * 1024 * 1024;

/** Content-addressed disk-backed SessionStore for Psychoscript's unload/trim APIs. */
export class DiskSessionStore implements Runtime.SessionStore {
	readonly dir: string;
	private readonly createdDirs = new Set<string>();
	private readonly knownKeys = new Set<string>();

	constructor(dir: string) {
		this.dir = dir;
	}

	async put(bytes: Uint8Array): Promise<string> {
		if (bytes.byteLength > MAX_BLOB_BYTES) {
			throw new Error(`Stored value exceeds limit (${bytes.byteLength} bytes)`);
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
			}
			this.knownKeys.add(key);
		}
		return key;
	}

	async get(key: string): Promise<Uint8Array> {
		if (!/^[a-f0-9]{16,64}$/.test(key)) {
			throw new Error(`Invalid store key: ${key}`);
		}
		const buf = await readFile(this.blobPath(key));
		this.knownKeys.add(key);
		return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
	}

	async clear(): Promise<void> {
		this.knownKeys.clear();
		this.createdDirs.clear();
		await rm(this.dir, { recursive: true, force: true });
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

function isMissing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}
