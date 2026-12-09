import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
	CONFIG_DIR_NAME,
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
	loadSkills,
	type Skill,
} from "@earendil-works/pi-coding-agent";
import { isWithin } from "../discovery.js";

export interface IndexedSkill {
	readonly name: string;
	readonly description: string;
	readonly filePath: string;
	readonly baseDir: string;
	readonly category: string | undefined;
	readonly scope: "user" | "project" | "temporary" | undefined;
	readonly disableModelInvocation: boolean;
}

type SkillHost = Pick<ExtensionAPI, "getCommands">;
type SkillContext = Pick<ExtensionContext, "cwd" | "isProjectTrusted">;

function loadFallbackMentionSkills(ctx: SkillContext): Skill[] {
	const agentDir = getAgentDir();
	const globalRoot = join(agentDir, "skills");
	const paths: string[] = [];
	if (ctx.isProjectTrusted()) {
		paths.push(join(ctx.cwd, CONFIG_DIR_NAME, "skills"));
		const userAgentsRoot = resolve(
			process.env["HOME"] || homedir(),
			".agents",
			"skills",
		);
		const projectAgentsRoots: string[] = [];
		for (let directory = resolve(ctx.cwd); ; directory = dirname(directory)) {
			projectAgentsRoots.push(join(directory, ".agents", "skills"));
			if (existsSync(join(directory, ".git"))) break;
			if (directory === dirname(directory)) {
				projectAgentsRoots.length = 1;
				break;
			}
		}
		paths.push(...projectAgentsRoots.filter((root) => root !== userAgentsRoot));
	}
	paths.push(globalRoot);

	const { skills } = loadSkills({
		cwd: ctx.cwd,
		agentDir,
		includeDefaults: false,
		skillPaths: paths.filter((path) => existsSync(path)),
	});
	return skills.map((skill) => ({
		...skill,
		sourceInfo: {
			...skill.sourceInfo,
			scope: isWithin(globalRoot, skill.filePath) ? "user" : "project",
		},
	}));
}

export class SkillIndex {
	private loadedSkills: readonly Skill[] = [];
	private readonly byName = new Map<string, IndexedSkill>();
	private host: { pi: SkillHost; ctx: SkillContext } | undefined;
	private hostSkillsKey: string | undefined;

	refreshFromHost(pi: SkillHost, ctx: SkillContext): void {
		this.loadedSkills = [];
		this.host = { pi, ctx };
		this.hostSkillsKey = undefined;
		this.refreshHostMentions();
	}

	updateFromSystemPrompt(skills: readonly Skill[], cwd: string): void {
		this.loadedSkills = [...skills];
		if (skills.length) {
			this.hostSkillsKey = undefined;
			this.replaceMentions(skills, cwd);
		}
	}

	getLoadedSkills(): readonly Skill[] {
		return this.loadedSkills;
	}

	listForUserMention(): readonly IndexedSkill[] {
		this.refreshHostMentions();
		return [...this.byName.values()];
	}

	resolveByName(name: string): IndexedSkill | undefined {
		this.refreshHostMentions();
		return this.byName.get(name);
	}

	private refreshHostMentions(): void {
		if (this.loadedSkills.length || !this.host) return;
		const { pi, ctx } = this.host;
		const commands = pi
			.getCommands()
			.filter((command) => command.source === "skill");
		const key = JSON.stringify(commands);
		if (key === this.hostSkillsKey) return;
		const skills = commands.length
			? commands.map(({ name, description, sourceInfo }) => ({
					name: name.slice("skill:".length),
					description: description ?? "",
					filePath: sourceInfo.path,
					baseDir: dirname(sourceInfo.path),
					sourceInfo,
					disableModelInvocation: false,
				}))
			: loadFallbackMentionSkills(ctx);
		this.replaceMentions(skills, ctx.cwd);
		this.hostSkillsKey = key;
	}

	private replaceMentions(skills: readonly Skill[], cwd: string): void {
		const globalRoot = join(getAgentDir(), "skills");
		const projectRoot = join(cwd, CONFIG_DIR_NAME, "skills");
		this.byName.clear();
		for (const {
			name,
			description,
			filePath,
			baseDir,
			sourceInfo,
			disableModelInvocation,
		} of skills) {
			let category: string | undefined;
			if (sourceInfo.scope === "project" || isWithin(projectRoot, baseDir)) {
				category = "session";
			} else if (isWithin(globalRoot, baseDir)) {
				const [group, nested] = relative(globalRoot, baseDir).split(sep);
				if (nested) category = group;
			}
			this.byName.set(name, {
				name,
				description,
				filePath,
				baseDir,
				category,
				scope: sourceInfo.scope,
				disableModelInvocation,
			});
		}
	}
}
