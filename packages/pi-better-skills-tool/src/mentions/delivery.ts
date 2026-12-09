import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { relative, resolve, sep } from "node:path";
import {
	type InputEvent,
	type InputEventResult,
	type ParsedSkillBlock,
	stripFrontmatter,
} from "@earendil-works/pi-coding-agent";
import { isWithin } from "../discovery.js";
import { packageFiles } from "../skill-package.js";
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

export function createMentionMessage(
	index: Pick<SkillIndex, "resolveByName">,
	text: string,
): MentionMessage | undefined {
	const mentions = parseMentions(text);
	if (!mentions.length) return;
	const userAgentsRoot = resolve(
		process.env["HOME"] || homedir(),
		".agents",
		"skills",
	);
	const skills: ParsedSkillBlock[] = [];
	for (const { name } of mentions) {
		const skill = index.resolveByName(name);
		if (!skill) continue;
		const entry = {
			name,
			description: skill.description,
			packageName: name,
			category: skill.category,
			directory: skill.baseDir,
			path: skill.filePath,
		};
		let body: string;
		let paths: string[];
		try {
			body = stripFrontmatter(readFileSync(skill.filePath, "utf8")).trim();
			paths = packageFiles(entry);
		} catch {
			continue;
		}
		const skillPath = resolve(skill.filePath);
		const inventory = paths
			.filter((path) => resolve(path) !== skillPath)
			.map((path) => relative(skill.baseDir, path).replaceAll(sep, "/"));
		let content = `References are relative to ${skill.baseDir}.\n\n${body}`;
		if (inventory.length) {
			const files = inventory.map((path) => `- ${path}`).join("\n");
			content += `\n\nSkill files:\n${files}`;
			if (
				!skill.disableModelInvocation &&
				!isWithin(userAgentsRoot, skillPath)
			) {
				content += `\n\nFor cataloged Markdown references, use \`skills read ${name} <reference>\`.`;
			}
		}
		skills.push({
			name,
			location: skill.filePath,
			content,
			userMessage: undefined,
		});
	}
	if (!skills.length) return undefined;

	const blocks = skills.map(({ name, location, content }) => {
		const path = location
			.replaceAll("&", "&amp;")
			.replaceAll('"', "&quot;")
			.replaceAll("<", "&lt;");
		return `<skill name="${name}" location="${path}">\n${content}\n</skill>`;
	});
	return {
		customType: MENTION_MESSAGE_TYPE,
		content: blocks.join("\n\n"),
		display: true,
		details: { version: 1, names: skills.map((skill) => skill.name), skills },
	};
}

export function deliverStreamingMentions(
	index: Pick<SkillIndex, "resolveByName">,
	event: InputEvent,
): InputEventResult | undefined {
	if (!event.streamingBehavior) return;
	const message = createMentionMessage(index, event.text);
	if (message)
		return { action: "transform", text: `${event.text}\n\n${message.content}` };
}
