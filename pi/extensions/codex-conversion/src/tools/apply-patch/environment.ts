import {
	lstat,
	mkdir,
	readFile,
	realpath,
	rename,
	rmdir,
	unlink,
	writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { getSystemErrorMessage } from "node:util";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import type {
	PatchEnvironment,
	PatchFileResult,
} from "../../shared/patch/environment.ts";

async function attempt<T>(run: () => Promise<T>): Promise<PatchFileResult<T>> {
	try {
		return { ok: true, value: await run() };
	} catch (cause) {
		const { code, errno, message } = cause as NodeJS.ErrnoException;
		return {
			ok: false,
			// The caller names the path. Node's own message repeats it with the syscall.
			error: Object.assign(
				new Error(
					errno === undefined ? message : getSystemErrorMessage(errno),
					{ cause },
				),
				{ code: code === "ENOENT" ? "not_found" : (code ?? "unknown") },
			),
		};
	}
}

/** Pi's own machine, for one apply_patch call. */
export function patchEnvironment(
	cwd: string,
	signal: AbortSignal | undefined,
): PatchEnvironment {
	return {
		id: "local",
		cwd,
		signal,
		withFileMutationQueues<T>(paths: readonly string[], run: () => Promise<T>) {
			const next = (index: number): Promise<T> =>
				index === paths.length
					? run()
					: withFileMutationQueue(paths[index]!, () => next(index + 1));
			return next(0);
		},
		absolutePath: async (path) => ({ ok: true, value: resolve(cwd, path) }),
		joinPath: async (parts) => ({ ok: true, value: join(...parts) }),
		canonicalPath: (path) => attempt(() => realpath(path)),
		fileInfo: (path) =>
			attempt(async () => {
				const info = await lstat(path);
				return {
					kind: info.isSymbolicLink()
						? "symlink"
						: info.isDirectory()
							? "directory"
							: info.isFile()
								? "file"
								: "other",
				};
			}),
		readBinaryFile: (path) => attempt(() => readFile(path)),
		writeFile: (path, contents) => attempt(() => writeFile(path, contents)),
		renameFile: (source, destination) =>
			attempt(() => rename(source, destination)),
		createDir: (path) => attempt(() => mkdir(path, { recursive: true })),
		remove: (path) =>
			attempt(async () =>
				(await lstat(path)).isDirectory() ? rmdir(path) : unlink(path),
			),
	};
}
