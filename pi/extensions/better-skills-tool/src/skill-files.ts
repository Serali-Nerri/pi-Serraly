import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { stripFrontmatter } from "@earendil-works/pi-coding-agent";
import type { SkillFiles, SkillEntry } from "./shared/skill-files.js";

export function localSkillFiles(signal?: AbortSignal): SkillFiles {
	return {
		check() {
			signal?.throwIfAborted();
		},
		async absolute(path) {
			return resolve(path);
		},
		async join(...parts) {
			return join(...parts);
		},
		async text(path) {
			return readFile(path, { encoding: "utf8", signal });
		},
		canonical: (path) => realpath(path),
		async optionalCanonical(path) {
			return realpath(path).catch(() => undefined);
		},
		async entries(path) {
			this.check();
			const entries: SkillEntry[] = [];
			for (const entry of await readdir(path, { withFileTypes: true })) {
				const kind = entry.isDirectory()
					? "directory"
					: entry.isFile()
						? "file"
						: entry.isSymbolicLink()
							? "symlink"
							: undefined;
				if (kind) entries.push({ name: entry.name, kind });
			}
			return entries;
		},
		async kind(entry, path) {
			if (entry.kind !== "symlink") return entry.kind;
			const target = await stat(path).catch(() => undefined);
			return target?.isDirectory()
				? "directory"
				: target?.isFile()
					? "file"
					: undefined;
		},
		async body(path) {
			return stripFrontmatter(await this.text(path)).trim();
		},
	};
}
