import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { buildSkillBlock, formatSkillBlockXml } from "../mentions/delivery.js";
import type { SkillIndex } from "../mentions/index-store.js";

export const SKILL_MODE_ENTRY_TYPE = "better-skills:mode";
export const SKILL_MODE_SECTION_NAME = "skill_mode";
export const SKILL_MODE_STATUS_KEY = "skill-mode";

export function readActiveSkillMode(
	entries: readonly SessionEntry[],
): string | null {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry?.type !== "custom" || entry.customType !== SKILL_MODE_ENTRY_TYPE)
			continue;
		if (entry.data === null) return null;
		if (typeof entry.data === "string" && entry.data.length > 0)
			return entry.data;
	}
	return null;
}

export async function formatSkillModeSection(
	index: Pick<SkillIndex, "resolveByName">,
	skillName: string,
): Promise<string | undefined> {
	const skill = index.resolveByName(skillName);
	if (!skill) return undefined;
	const block = await buildSkillBlock(skill);
	if (!block) return undefined;
	return `Active skill mode: ${skill.name}. Follow these instructions on every turn until this mode is changed or turned off.\n\n${formatSkillBlockXml(block)}`;
}
