import type { CatalogSkill } from "./discovery.ts";
import {
	isWithin,
	relative,
	visibleEntries,
	type SkillFiles,
} from "./skill-files.ts";

export interface ReferenceEntry {
	readonly reference: string;
	readonly qualified: string;
	readonly path: string;
	readonly canonical: string;
}

interface Inventory {
	readonly paths: string[];
	readonly byQualified: Map<string, ReferenceEntry>;
	readonly byShort: Map<string, ReferenceEntry>;
}

// Cache only within a read group. Assets expose one level for the path inventory,
// but only files can be selected as Markdown references.
export async function inventory(
	skill: CatalogSkill,
	files: SkillFiles,
	cache: PackageFileCache,
) {
	const existing = cache.get(skill);
	if (existing) return existing;
	const paths: string[] = [];
	const byQualified = new Map<string, ReferenceEntry>();
	const byShort = new Map<string, ReferenceEntry>();
	const result = { paths, byQualified, byShort };
	if (relative(skill.directory, skill.path) !== "SKILL.md") {
		paths.push(skill.path);
		cache.set(skill, result);
		return result;
	}
	const root = await files.canonical(skill.directory);
	const referencesRoot = await files.join(skill.directory, "references");
	const visited = new Set<string>();
	async function visit(
		directory: string,
		canonical: string,
		assets: boolean,
	): Promise<void> {
		if (visited.has(canonical) && !assets) return;
		if (!assets) visited.add(canonical);
		for (const entry of await visibleEntries(files, directory)) {
			const path = await files.join(directory, entry.name);
			const kind = await files.kind(entry, path);
			if (!kind) continue;
			const real = await files.optionalCanonical(path);
			if (!real || !isWithin(root, real)) continue;
			if (kind === "directory" && !assets) {
				if (entry.name !== "node_modules")
					await visit(
						path,
						real,
						directory === skill.directory && entry.name === "assets",
					);
				continue;
			}
			paths.push(path);
			if (
				kind !== "file" ||
				path === skill.path ||
				!path.toLowerCase().endsWith(".md")
			)
				continue;
			const preferred = isWithin(referencesRoot, path);
			const reference = relative(
				preferred ? referencesRoot : skill.directory,
				path,
			).slice(0, -3);
			const qualified = preferred ? "references/" + reference : reference;
			const item = { reference, qualified, path, canonical: real };
			byQualified.set(qualified, item);
			if (preferred || !byShort.has(reference)) byShort.set(reference, item);
		}
	}
	await visit(skill.directory, root, false);
	paths.sort((a, b) =>
		a === skill.path ? -1 : b === skill.path ? 1 : a.localeCompare(b),
	);
	cache.set(skill, result);
	return result;
}

export type PackageFileCache = Map<CatalogSkill, Inventory>;
