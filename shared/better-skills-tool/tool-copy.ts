import { isValidSkillIdentifier } from "./skill-validation.ts";

export const SKILLS_DESCRIPTION = "Load skill instructions and references";
export const SKILLS_COMMAND = "list | read <skill>";
export const SKILLS_USAGE =
	"list [category...] | read <skill> [skill-or-reference...]";
export const REFERENCE_USAGE =
	"Reference-only selectors skip first skill body. Both: read skill; read other/references/topic";

// Malformed frontmatter and bulk installs never enter developer instructions inline.
export function newSkillsNotice(added: readonly string[]) {
	return added.length <= 12 && added.every(isValidSkillIdentifier)
		? "New skills: " + added.join(", ")
		: "New skills available. Empty call for updated catalog";
}
