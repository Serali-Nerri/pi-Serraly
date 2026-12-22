import { relative, sep } from "node:path";
import type {
	InputEvent,
	InputEventResult,
	ParsedSkillBlock,
} from "@earendil-works/pi-coding-agent";
import type { CatalogSkill } from "../discovery.js";
import { packageFiles, readSkillBody } from "../skill-package.js";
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

export function buildSkillBlock(
	skill: CatalogSkill,
): ParsedSkillBlock | undefined {
	let content: string;
	let paths: string[];
	try {
		content = readSkillBody(skill);
		paths = packageFiles(skill);
	} catch {
		return undefined;
	}
	const inventory = paths
		.filter((path) => path !== skill.filePath)
		.map((path) => relative(skill.baseDir, path).replaceAll(sep, "/"));
	if (inventory.length) {
		const files = inventory.map((path) => `- ${path}`).join("\n");
		if (content) content += "\n\n";
		content += `Skill files:\n${files}`;
	}
	return {
		name: skill.name,
		location: skill.filePath,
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

export function createMentionMessage(
	index: Pick<SkillIndex, "resolveByName">,
	text: string,
	excludedSkill?: string | null,
): MentionMessage | undefined {
	const skills: ParsedSkillBlock[] = [];
	for (const { name } of parseMentions(text)) {
		const skill = index.resolveByName(name);
		if (!skill || skill.name === excludedSkill) continue;
		const block = buildSkillBlock(skill);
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

export function deliverStreamingMentions(
	index: Pick<SkillIndex, "resolveByName">,
	event: InputEvent,
	excludedSkill?: string | null,
): InputEventResult | undefined {
	if (!event.streamingBehavior) return;
	const message = createMentionMessage(index, event.text, excludedSkill);
	if (message)
		return { action: "transform", text: `${event.text}\n\n${message.content}` };
}
