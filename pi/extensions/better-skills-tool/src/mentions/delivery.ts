import { relative, sep } from "node:path";
import type {
	InputEvent,
	InputEventResult,
	ParsedSkillBlock,
} from "@earendil-works/pi-coding-agent";
import type { CatalogSkill } from "../discovery.js";
import { inventory } from "../shared/skill-inventory.js";
import { localSkillFiles } from "../skill-files.js";
import type { SkillIndex } from "./index-store.js";
import { parseMentions } from "./parser.js";

export const MENTION_MESSAGE_TYPE = "better-skills:mention";

export interface MentionDeliveryDetails {
	readonly version: 1;
	readonly names: readonly string[];
	readonly skills: readonly ParsedSkillBlock[];
}

interface MentionMessage {
	customType: typeof MENTION_MESSAGE_TYPE;
	content: string;
	display: true;
	details: MentionDeliveryDetails;
}

export async function buildSkillBlock(
	skill: CatalogSkill,
): Promise<ParsedSkillBlock | undefined> {
	let content: string;
	let paths: string[];
	try {
		const files = localSkillFiles();
		content = await files.body(skill.path);
		paths = (await inventory(skill, files, new Map())).paths;
	} catch {
		return undefined;
	}
	const additional = paths
		.filter((path) => path !== skill.path)
		.map((path) => relative(skill.directory, path).replaceAll(sep, "/"));
	if (additional.length) {
		const files = additional.map((path) => `- ${path}`).join("\n");
		if (content) content += "\n\n";
		content += `Skill files:\n${files}`;
	}
	return {
		name: skill.name,
		location: skill.path,
		content,
		userMessage: undefined,
	};
}

function escapeAttribute(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;");
}

export function formatSkillBlockXml(block: ParsedSkillBlock): string {
	const name = escapeAttribute(block.name);
	const path = escapeAttribute(block.location);
	return `<skill name="${name}" location="${path}">\n${block.content}\n</skill>`;
}

export async function createMentionMessage(
	index: Pick<SkillIndex, "resolveByName">,
	text: string,
	excludedSkill?: string | null,
): Promise<MentionMessage | undefined> {
	const skills: ParsedSkillBlock[] = [];
	for (const { name } of parseMentions(text)) {
		const skill = index.resolveByName(name);
		if (!skill || skill.name === excludedSkill) continue;
		const block = await buildSkillBlock(skill);
		if (block) skills.push(block);
	}
	if (!skills.length) return undefined;

	return {
		customType: MENTION_MESSAGE_TYPE,
		content: skills.map(formatSkillBlockXml).join("\n\n"),
		display: true,
		details: { version: 1, names: skills.map((skill) => skill.name), skills },
	};
}

export async function deliverStreamingMentions(
	index: Pick<SkillIndex, "resolveByName">,
	event: InputEvent,
	excludedSkill?: string | null,
): Promise<InputEventResult | undefined> {
	if (!event.streamingBehavior) return;
	const message = await createMentionMessage(index, event.text, excludedSkill);
	if (message)
		return { action: "transform", text: `${event.text}\n\n${message.content}` };
}
