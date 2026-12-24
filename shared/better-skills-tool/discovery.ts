import { isWithin, relative } from "./skill-files.ts";

export interface CatalogSkill {
	readonly name: string;
	readonly description: string;
	readonly category: string | undefined;
	readonly directory: string;
	readonly path: string;
	readonly disableModelInvocation?: boolean;
}

export interface SkillCatalog {
	readonly skills: CatalogSkill[];
	/** Roam's native prompt omits mention-only skills. Ask the host by exact name, never by directory. */
	readonly lookup?: (name: string) => Promise<CatalogSkill | undefined>;
}

export function skillCategory(
	directory: string,
	project: boolean,
	userRoots: readonly string[],
): string | undefined {
	if (project) return "session";
	const root = userRoots.find((dir) => isWithin(dir, directory));
	if (!root) return undefined;
	const [category, nested] = relative(root, directory).split("/");
	return nested ? category : undefined;
}

function categoryRank(category: string | undefined): number {
	if (!category) return 0;
	if (category === "session") return 1;
	return 2;
}

export function sortSkills(skills: CatalogSkill[]): CatalogSkill[] {
	return skills.sort(
		(a, b) =>
			categoryRank(a.category) - categoryRank(b.category) ||
			(a.category ?? "").localeCompare(b.category ?? "") ||
			a.name.localeCompare(b.name),
	);
}
