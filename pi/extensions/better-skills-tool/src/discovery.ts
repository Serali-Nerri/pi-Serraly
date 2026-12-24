import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	skillCategory,
	type CatalogSkill as SharedSkill,
} from "./shared/discovery.js";
import { isWithin } from "./shared/skill-files.js";

export interface LoadedSkill {
	name: string;
	description: string;
	filePath: string;
	baseDir: string;
	disableModelInvocation?: boolean;
	sourceInfo?: { scope?: string; source?: string };
}

export interface CatalogSkill extends SharedSkill {
	sourceInfo?: { scope?: string };
}

export function categorizeSkills(
	skills: readonly LoadedSkill[],
	cwd: string,
	globalRoot = join(getAgentDir(), "skills"),
): CatalogSkill[] {
	const projectRoot = join(cwd, CONFIG_DIR_NAME, "skills");
	const userRoots = [
		globalRoot,
		join(process.env["HOME"] || homedir(), ".agents", "skills"),
	];
	return skills.map((skill) => {
		const baseDir = resolve(skill.baseDir);
		return {
			name: skill.name,
			description: skill.description,
			path: resolve(skill.filePath),
			directory: baseDir,
			disableModelInvocation: skill.disableModelInvocation ?? false,
			...(skill.sourceInfo ? { sourceInfo: skill.sourceInfo } : {}),
			category: skillCategory(
				baseDir,
				skill.sourceInfo?.scope === "project" || isWithin(projectRoot, baseDir),
				userRoots,
			),
		};
	});
}
