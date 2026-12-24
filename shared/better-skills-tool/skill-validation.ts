const MAX_NAME_LENGTH = 64;
const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whether `name` is a valid kebab-case skill or category identifier. */
export function isValidSkillIdentifier(name: string): boolean {
	return name.length <= MAX_NAME_LENGTH && KEBAB_RE.test(name);
}
