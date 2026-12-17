import { parseFrontmatter } from "@earendil-works/pi-coding-agent";

const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;

export interface SkillDocument {
	frontmatter: Partial<Record<"name" | "description", string>> & {
		disableModelInvocation?: boolean;
	};
	body: string;
}

interface SkillFields {
	name: string;
	description: string;
	packageName: string;
	body: string;
}

export function parseSkillDocument(
	content: string,
	label: string,
): SkillDocument {
	try {
		const { frontmatter, body } = parseFrontmatter(content);
		const { name, description } = frontmatter;
		return {
			frontmatter: {
				...(typeof name === "string" ? { name } : {}),
				...(typeof description === "string"
					? { description: description.trim() }
					: {}),
				disableModelInvocation:
					frontmatter["disable-model-invocation"] === true,
			},
			body: body.trim(),
		};
	} catch (error) {
		throw new Error(
			`${label}: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
}

export function validateSkill(skill: SkillFields): void {
	const errors: string[] = [];
	if (!skill.name) errors.push("name is required");
	else {
		if (skill.name.length > MAX_NAME_LENGTH)
			errors.push(`name exceeds ${MAX_NAME_LENGTH} characters`);
		if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name)) {
			errors.push(
				"name must contain only lowercase letters, numbers, and single hyphens",
			);
		}
	}
	if (!skill.description?.trim()) errors.push("description is required");
	else if (skill.description.length > MAX_DESCRIPTION_LENGTH) {
		errors.push(`description exceeds ${MAX_DESCRIPTION_LENGTH} characters`);
	}
	if (!skill.body) errors.push("Markdown body is required");
	if (errors.length)
		throw new Error(`${skill.packageName}: ${errors.join("; ")}`);
}
