import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { NotebookFiles } from "../shared/notebook-session.ts";

/** The notebook's files in a project on this machine. */
export function notebookFiles(cwd: string): NotebookFiles {
	return {
		async read(file) {
			try {
				return await readFile(join(cwd, file), "utf8");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT")
					return undefined;
				throw error;
			}
		},
		async write(file, text) {
			const path = join(cwd, file);
			const next = path + "." + process.pid + ".tmp";
			await mkdir(dirname(path), { recursive: true });
			await writeFile(next, text);
			await rename(next, path);
		},
	};
}
