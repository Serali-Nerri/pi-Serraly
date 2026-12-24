import {
	appendedPath,
	parentPath,
	type Context,
} from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import {
	type CatalogSkill,
	skillCategory,
	sortSkills,
} from "../shared/discovery.ts";
import { isWithin } from "../shared/skill-files.ts";

// Pi Roam 1.11 exposes the rendered prompt section, not its underlying skill list.
const header = [
	"The following skills provide specialized instructions for specific tasks.",
	"Use the read tool to load a skill's file when the task matches its description.",
	"Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
	"",
	"<available_skills>",
	"",
].join("\n");
const footer = "</available_skills>";
const entities: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
};

function unescapeXml(value: string) {
	return value.replace(
		/&(amp|lt|gt|quot|apos);/g,
		(_, entity: string) => entities[entity]!,
	);
}

/** Leave unrecognized sections untouched, including partial matches or additional instructions. */
export async function nativeCatalog(
	text: string,
	env: ExecutionEnv,
	context: Context,
): Promise<CatalogSkill[] | undefined> {
	if (!text.startsWith(header) || !text.endsWith(footer)) return undefined;
	const content = text.slice(header.length, -footer.length);
	const row =
		/  <skill>\n    <name>([^<>]+)<\/name>\n    <description>([^<>]+)<\/description>\n    <location>([^<>]+)<\/location>\n  <\/skill>\n/y;
	if (!content || /&(?!(?:amp|lt|gt|quot|apos);)/.test(content))
		return undefined;

	const home = await env.canonicalPath("~", context);
	if (!home.ok) return undefined;
	const roots = [
		appendedPath(home.value, ".config/pi/skills"),
		appendedPath(home.value, ".agents/skills"),
	];
	const userRoots = roots.filter((path) => path !== undefined);
	if (userRoots.length !== roots.length) return undefined;

	const skills: CatalogSkill[] = [];
	while (row.lastIndex < content.length) {
		const match = row.exec(content);
		if (!match) return undefined;
		const path = unescapeXml(match[3]!);
		const directory = parentPath(path);
		if (!directory) return undefined;
		const project = !userRoots.some((root) => isWithin(root, directory));
		skills.push({
			name: unescapeXml(match[1]!),
			description: unescapeXml(match[2]!),
			directory,
			path,
			category: skillCategory(directory, project, userRoots),
		});
	}
	return sortSkills(skills);
}
