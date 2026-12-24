import { Buffer } from "node:buffer";
import type { CatalogSkill, SkillCatalog } from "./discovery.ts";
import { isAbsolute, isWithin, type SkillFiles } from "./skill-files.ts";
import {
	inventory,
	type ReferenceEntry,
	type PackageFileCache,
} from "./skill-inventory.ts";

export type SkillRead = {
	readonly name: string;
	readonly skillPath: string;
	readonly path: string;
	readonly kind: "skill" | "reference";
};

export interface SkillReadOutput {
	output: string;
	reads: { read: SkillRead; start: number; end: number }[];
}

type ReferenceSelection = ReferenceEntry & {
	readonly kind: "reference";
	readonly skill: CatalogSkill;
};
type ReadSelection =
	| { readonly kind: "skill"; readonly skill: CatalogSkill }
	| ReferenceSelection;

function withoutMarkdownSuffix(name: string): string {
	return name.replace(/\.md$/i, "");
}

function normalizedPath(name: string): string {
	return name.replaceAll("\\", "/");
}

function stripPathPrefix(name: string, prefix: string): string {
	return name.toLowerCase().startsWith(prefix.toLowerCase())
		? name.slice(prefix.length)
		: name;
}

function referenceCandidates(name: string, skill: CatalogSkill): string[] {
	const normalized = stripPathPrefix(normalizedPath(name), "./");
	const skillRelative = stripPathPrefix(normalized, `${skill.name}/`);
	const packageRelative = stripPathPrefix(skillRelative, "references/");
	return [
		...new Set([
			normalized,
			withoutMarkdownSuffix(normalized),
			skillRelative,
			withoutMarkdownSuffix(skillRelative),
			packageRelative,
			withoutMarkdownSuffix(packageRelative),
		]),
	];
}

async function findSkillByName(
	{ skills, lookup }: SkillCatalog,
	name: string,
): Promise<CatalogSkill | undefined> {
	return skills.find((skill) => skill.name === name) ?? (await lookup?.(name));
}

async function isOwnSkillDocument(
	name: string,
	skill: CatalogSkill,
	files: SkillFiles,
): Promise<boolean> {
	const normalized = stripPathPrefix(normalizedPath(name), "./").toLowerCase();
	return (
		normalized === "skill.md" ||
		(skill.name !== "references" &&
			normalized === `${skill.name.toLowerCase()}/skill.md`) ||
		(isAbsolute(name) && (await files.absolute(name)) === skill.path)
	);
}

async function findReference(
	skill: CatalogSkill,
	name: string,
	files: SkillFiles,
	cache: PackageFileCache,
	preferQualified = false,
): Promise<ReferenceSelection | undefined> {
	const { byQualified, byShort } = await inventory(skill, files, cache);
	if (isAbsolute(name)) {
		const requested = await files.absolute(name);
		const matched = [...byQualified.values()].find(
			(entry) => entry.path === requested,
		);
		return matched ? { kind: "reference", skill, ...matched } : undefined;
	}
	const normalized = stripPathPrefix(normalizedPath(name), "./");
	const hasSkillPrefix =
		!preferQualified &&
		normalized.toLowerCase().startsWith(`${skill.name.toLowerCase()}/`);
	const skillRelative = hasSkillPrefix
		? normalized.slice(skill.name.length + 1)
		: normalized;
	const exactSkillRelative = withoutMarkdownSuffix(skillRelative);
	if (skillRelative.toLowerCase().startsWith("references/")) {
		const qualified = withoutMarkdownSuffix(
			`references/${skillRelative.slice("references/".length)}`,
		);
		const matched =
			byQualified.get(exactSkillRelative) ?? byQualified.get(qualified);
		return matched ? { kind: "reference", skill, ...matched } : undefined;
	}
	if (preferQualified || hasSkillPrefix) {
		const matched = byQualified.get(exactSkillRelative);
		if (matched) return { kind: "reference", skill, ...matched };
	}
	for (const candidate of referenceCandidates(name, skill)) {
		const matched = byShort.get(candidate) ?? byQualified.get(candidate);
		if (matched) return { kind: "reference", skill, ...matched };
	}
	return undefined;
}

function unknownReferenceForSkill(name: string, skill: CatalogSkill): never {
	throw new Error(
		`Unknown reference "${name}" for skill "${skill.name}". Use "read ${skill.name}" to inspect its reference paths`,
	);
}

async function resolveExplicitSelection(
	catalog: SkillCatalog,
	name: string,
	files: SkillFiles,
	cache: PackageFileCache,
): Promise<ReadSelection | undefined> {
	if (isAbsolute(name)) {
		const path = await files.absolute(name);
		for (const skill of catalog.skills) {
			if (skill.disableModelInvocation) continue;
			if (path === skill.path) return { kind: "skill", skill };
			if (!isWithin(skill.directory, path)) continue;
			const reference = await findReference(skill, path, files, cache);
			if (reference) return reference;
		}
		return undefined;
	}
	const normalized = stripPathPrefix(normalizedPath(name), "./");
	const slash = normalized.indexOf("/");
	if (slash <= 0) return undefined;
	const skill = await findSkillByName(catalog, normalized.slice(0, slash));
	if (!skill) return undefined;
	const requested = normalized.slice(slash + 1);
	if (requested.toLowerCase() === "skill.md") return { kind: "skill", skill };
	return (
		(await findReference(skill, requested, files, cache, true)) ??
		unknownReferenceForSkill(requested, skill)
	);
}

async function resolvePrimarySelection(
	catalog: SkillCatalog,
	name: string,
	files: SkillFiles,
	cache: PackageFileCache,
): Promise<ReadSelection> {
	const direct =
		(await findSkillByName(catalog, name)) ??
		catalog.skills.find(
			(skill) =>
				!skill.disableModelInvocation &&
				skill.name === withoutMarkdownSuffix(name),
		);
	if (direct) return { kind: "skill", skill: direct };
	const explicit = await resolveExplicitSelection(catalog, name, files, cache);
	if (explicit) return explicit;
	const available = catalog.skills
		.filter((skill) => !skill.disableModelInvocation)
		.map((skill) => skill.name);
	throw new Error(
		`Unknown skill "${name}". Available: ${available.join(", ") || "none"}`,
	);
}

async function resolveAdditionalSelection(
	catalog: SkillCatalog,
	name: string,
	selectedSkill: CatalogSkill,
	files: SkillFiles,
	cache: PackageFileCache,
): Promise<ReadSelection> {
	const normalized = stripPathPrefix(normalizedPath(name), "./");
	if (normalized.toLowerCase().startsWith("references/")) {
		return (
			(await findReference(selectedSkill, name, files, cache, true)) ??
			unknownReferenceForSkill(name, selectedSkill)
		);
	}
	if (!normalized.includes("/")) {
		const exactSkill = await findSkillByName(catalog, name);
		if (exactSkill) return { kind: "skill", skill: exactSkill };
	}
	const explicit = await resolveExplicitSelection(catalog, name, files, cache);
	if (explicit) return explicit;
	return (
		(await findReference(selectedSkill, name, files, cache)) ??
		unknownReferenceForSkill(name, selectedSkill)
	);
}

function deduplicateSelections(selections: ReadSelection[]): ReadSelection[] {
	const seen = new Set<string>();
	return selections.filter((selection) => {
		const path =
			selection.kind === "skill" ? selection.skill.path : selection.path;
		if (seen.has(path)) return false;
		seen.add(path);
		return true;
	});
}

/** Read one or more skills and/or scoped Markdown references with inventory and read receipts. */
export async function readSkillPackage(
	catalog: SkillCatalog,
	name: string,
	selectors: string[],
	files: SkillFiles,
): Promise<SkillReadOutput> {
	const cache: PackageFileCache = new Map();
	const primary = await resolvePrimarySelection(catalog, name, files, cache);
	let selectedSkill = primary.skill;
	const additional: ReadSelection[] = [];
	for (const selector of selectors) {
		if (await isOwnSkillDocument(selector, selectedSkill, files)) continue;
		const selection = await resolveAdditionalSelection(
			catalog,
			selector,
			selectedSkill,
			files,
			cache,
		);
		additional.push(selection);
		if (selection.kind === "skill") selectedSkill = selection.skill;
	}
	const selections = deduplicateSelections(
		primary.kind === "skill" &&
			additional.length > 0 &&
			additional.every((s) => s.kind === "reference")
			? additional
			: [primary, ...additional],
	);
	return formatSelections(selections, files, cache);
}

async function formatSelections(
	selections: ReadSelection[],
	files: SkillFiles,
	cache: PackageFileCache,
): Promise<SkillReadOutput> {
	const referencesOnly = selections.every((s) => s.kind === "reference");
	const oneSkill = new Set(selections.map((s) => s.skill.name)).size === 1;
	const uniqueShortRefs =
		referencesOnly &&
		new Set(selections.map((s) => (s.kind === "reference" ? s.reference : "")))
			.size === selections.length;

	const result: SkillReadOutput = { output: "", reads: [] };
	const sources: string[] = [];
	for (const selection of selections) {
		if (result.reads.length) result.output += "\n\n";
		const { skill, kind } = selection;
		const path = kind === "skill" ? skill.path : selection.path;
		const body =
			kind === "skill"
				? await files.body(path)
				: (await files.text(selection.canonical)).trim();
		if (selections.length > 1) {
			const label =
				kind === "skill"
					? skill.name
					: referencesOnly && oneSkill
						? uniqueShortRefs
							? selection.reference
							: selection.qualified
						: `${skill.name}/${selection.qualified}`;
			result.output += `--- ${label} ---\n`;
		}
		const start = Buffer.byteLength(result.output);
		result.output += body;
		result.reads.push({
			read: { name: skill.name, skillPath: skill.path, path, kind },
			start,
			end: Buffer.byteLength(result.output),
		});
		if (kind === "skill") {
			const { paths: pkgPaths } = await inventory(skill, files, cache);
			if (body) result.output += "\n\n";
			result.output += `---\nSkill paths (${pkgPaths.length}):\n${pkgPaths.map((p) => `- ${p}`).join("\n")}`;
		} else {
			sources.push(`- ${path}`);
		}
	}
	if (sources.length)
		result.output += `\n\n---\nSources:\n${sources.join("\n")}`;
	return result;
}
