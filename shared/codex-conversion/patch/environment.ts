/** A file access that failed. `code` is `not_found`, `aborted` or something the engine doesn’t branch on. */
interface PatchFileError extends Error {
	readonly code: string;
}
export type PatchFileResult<T> =
	| { ok: true; value: T }
	| { ok: false; error: PatchFileError };

/** The files one patch may touch. Each host brings its own, bound to the call’s signal. */
export interface PatchEnvironment {
	/** Names the filesystem, so that calls through different objects queue for the same file. */
	readonly id: string;
	readonly cwd: string;
	readonly signal: AbortSignal | undefined;
	withFileMutationQueues?<T>(
		paths: readonly string[],
		run: () => Promise<T>,
	): Promise<T>;
	absolutePath(path: string): Promise<PatchFileResult<string>>;
	joinPath(parts: string[]): Promise<PatchFileResult<string>>;
	canonicalPath(path: string): Promise<PatchFileResult<string>>;
	/** Doesn’t follow symbolic links. */
	fileInfo(path: string): Promise<PatchFileResult<{ readonly kind: string }>>;
	readBinaryFile(path: string): Promise<PatchFileResult<Uint8Array>>;
	writeFile(path: string, contents: string): Promise<PatchFileResult<unknown>>;
	renameFile(
		source: string,
		destination: string,
	): Promise<PatchFileResult<void>>;
	/** Creates missing parents too. */
	createDir(path: string): Promise<PatchFileResult<unknown>>;
	/** Removes one file, link or empty folder. */
	remove(path: string): Promise<PatchFileResult<unknown>>;
}

export function getOrThrow<T>(result: PatchFileResult<T>): T {
	if (!result.ok) throw result.error;
	return result.value;
}
