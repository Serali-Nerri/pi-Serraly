import { posix, win32 } from "node:path";

export interface SkillEntry {
	readonly name: string;
	readonly kind: "directory" | "file" | "symlink";
}

// All input paths are in the skill owner's filesystem, not necessarily the worker's.
export interface SkillFiles {
	check(): void;
	absolute(path: string): Promise<string>;
	join(...parts: string[]): Promise<string>;
	text(path: string): Promise<string>;
	body(path: string): Promise<string>;
	canonical(path: string): Promise<string>;
	optionalCanonical(path: string): Promise<string | undefined>;
	entries(path: string): Promise<SkillEntry[]>;
	kind(
		entry: SkillEntry,
		path: string,
	): Promise<"directory" | "file" | undefined>;
}

export async function visibleEntries(files: SkillFiles, path: string) {
	return (await files.entries(path))
		.filter((entry) => !entry.name.startsWith("."))
		.sort((a, b) => a.name.localeCompare(b.name));
}

/** Lexically inspect whether `path` is absolute (POSIX or Windows). */
export function isAbsolute(path: string): boolean {
	return posix.isAbsolute(path) || win32.isAbsolute(path);
}

function pathStyle(path: string) {
	return /^[A-Za-z]:[\\/]|^\\\\/.test(path) ? win32 : posix;
}

/** Relative path from `root` to `path` with forward slashes. */
export function relative(root: string, path: string): string {
	return pathStyle(root).relative(root, path).replaceAll("\\", "/");
}

/** Whether `path` lies inside (or equals) `root`. */
export function isWithin(root: string, path: string): boolean {
	const child = relative(root, path);
	return (
		child === "" ||
		(child !== ".." && !child.startsWith("../") && !isAbsolute(child))
	);
}
