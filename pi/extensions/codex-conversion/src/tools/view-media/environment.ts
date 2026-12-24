import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MediaEnvironment } from "../../shared/media/ffmpeg.ts";

const RUN_TIMEOUT_MS = 60_000;

/** Pi's own machine, for one view_media call. */
export function mediaEnvironment(
	signal: AbortSignal | undefined,
): MediaEnvironment {
	return {
		run: ([program, ...args]) =>
			new Promise((resolve, reject) => {
				execFile(
					program,
					args,
					{
						encoding: "utf8",
						maxBuffer: 1024 * 1024,
						timeout: RUN_TIMEOUT_MS,
						windowsHide: true,
						...(signal ? { signal } : {}),
					},
					(error, stdout, stderr) => {
						if (!error) return resolve({ exitCode: 0, stdout, stderr });
						if (error.code === "ENOENT") return resolve(undefined);
						if (typeof error.code === "number")
							return resolve({ exitCode: error.code, stdout, stderr });
						if (error.killed && !signal?.aborted)
							return reject(
								new Error(
									`${program} took longer than ${RUN_TIMEOUT_MS / 1000} seconds. Use a shorter window`,
								),
							);
						reject(error);
					},
				);
			}),
		async withTempDir(use) {
			const dir = await mkdtemp(join(tmpdir(), "pcc-media-"));
			try {
				return await use(dir);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
		join: async (...parts) => join(...parts),
		listDir: (path) => readdir(path),
		readFile: (path) => readFile(path, { signal }),
	};
}
