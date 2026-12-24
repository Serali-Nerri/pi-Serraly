import { categorizeSkills, type LoadedSkill } from "./discovery.js";
import { localSkillFiles } from "./skill-files.js";
import { runSkills as runCommand, catalogPage } from "./shared/command.js";
import { sortSkills } from "./shared/discovery.js";
import { SKILLS_USAGE } from "./shared/tool-copy.js";

const usage = SKILLS_USAGE + '\nJS: tools.skills("read <skill>")';

export function promptCatalog(skills: readonly LoadedSkill[], cwd: string) {
	return catalogPage(sortSkills(categorizeSkills(skills, cwd)), usage);
}

export function runSkills(
	input: string,
	loadedSkills: readonly LoadedSkill[],
	cwd: string,
	globalRoot?: string,
	signal?: AbortSignal,
) {
	const skills = sortSkills(categorizeSkills(loadedSkills, cwd, globalRoot));
	return runCommand(input, localSkillFiles(signal), { skills }, usage);
}
