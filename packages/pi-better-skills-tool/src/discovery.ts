import { type Dirent, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";

export interface LoadedSkill {
	name: string;
	description: string;
	filePath: string;
	baseDir: string;
	disableModelInvocation?: boolean;
	sourceInfo?: { scope?: string };
}

export interface CatalogSkill extends LoadedSkill {
	category: string | undefined;
}

export function directoryEntries(directory: string): Dirent[] {
	return readdirSync(directory, { withFileTypes: true })
		.sort((left, right) => left.name.localeCompare(right.name))
		.filter((entry) => !entry.name.startsWith("."));
}

export function entryKind(
	entry: Dirent,
	path: string,
): "directory" | "file" | undefined {
	if (entry.isDirectory()) return "directory";
	if (entry.isFile()) return "file";
	if (!entry.isSymbolicLink()) return undefined;
	try {
		const target = statSync(path);
		if (target.isDirectory()) return "directory";
		if (target.isFile()) return "file";
	} catch {
		return undefined;
	}
	return undefined;
}

export function isWithin(root: string, path: string): boolean {
	const child = relative(root, path);
	return (
		child === "" ||
		(!child.startsWith(`..${sep}`) && child !== ".." && !isAbsolute(child))
	);
}

function categoryRank(category: string | undefined): number {
	if (!category) return 0;
	if (category === "session") return 1;
	return 2;
}

export function categorizeSkills(
	skills: readonly LoadedSkill[],
	cwd: string,
	globalRoot = join(getAgentDir(), "skills"),
): CatalogSkill[] {
	const projectRoot = join(cwd, CONFIG_DIR_NAME, "skills");
	const userRoots = [
		globalRoot,
		join(process.env["HOME"] || homedir(), ".agents", "skills"),
	];
	return skills.map((skill) => {
		const baseDir = resolve(skill.baseDir);
		let category: string | undefined;
		if (
			skill.sourceInfo?.scope === "project" ||
			isWithin(projectRoot, baseDir)
		) {
			category = "session";
		} else {
			const root = userRoots.find((dir) => isWithin(dir, baseDir));
			if (root) {
				const [group, nested] = relative(root, baseDir).split(sep);
				if (nested) category = group;
			}
		}
		return { ...skill, baseDir, filePath: resolve(skill.filePath), category };
	});
}

export function toolSkills(
	loadedSkills: readonly LoadedSkill[],
	cwd: string,
	globalRoot?: string,
): CatalogSkill[] {
	const skills = categorizeSkills(loadedSkills, cwd, globalRoot);
	return skills.sort(
		(left, right) =>
			categoryRank(left.category) - categoryRank(right.category) ||
			(left.category ?? "").localeCompare(right.category ?? "") ||
			left.name.localeCompare(right.name),
	);
}
