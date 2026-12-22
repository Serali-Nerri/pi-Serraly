import { dirname } from "node:path";
import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent";
import {
	type CatalogSkill,
	categorizeSkills,
	type LoadedSkill,
} from "../discovery.js";

export class SkillIndex {
	private loadedSkills: readonly Skill[] = [];
	private readonly byName = new Map<string, CatalogSkill>();
	private host:
		| { pi: Pick<ExtensionAPI, "getCommands">; cwd: string; key?: string }
		| undefined;

	refreshFromHost(pi: Pick<ExtensionAPI, "getCommands">, cwd: string): void {
		this.loadedSkills = [];
		this.host = { pi, cwd };
		this.refreshHostMentions();
	}

	updateFromSystemPrompt(skills: readonly Skill[], cwd: string): void {
		this.host = undefined;
		this.loadedSkills = [...skills];
		this.replaceMentions(skills, cwd);
	}

	getLoadedSkills(): readonly Skill[] {
		return this.loadedSkills;
	}

	listForUserMention(): readonly CatalogSkill[] {
		this.refreshHostMentions();
		return [...this.byName.values()];
	}

	resolveByName(name: string): CatalogSkill | undefined {
		this.refreshHostMentions();
		return this.byName.get(name);
	}

	private refreshHostMentions(): void {
		// Pi can add commands via resources_discover after session_start.
		if (!this.host) return;
		const commands = this.host.pi
			.getCommands()
			.filter((command) => command.source === "skill");
		const key = JSON.stringify(commands);
		if (key === this.host.key) return;
		const skills = commands.map(({ name, description, sourceInfo }) => ({
			name: name.slice("skill:".length),
			description: description ?? "",
			filePath: sourceInfo.path,
			baseDir: dirname(sourceInfo.path),
			sourceInfo,
		}));
		this.replaceMentions(skills, this.host.cwd);
		this.host.key = key;
	}

	private replaceMentions(skills: readonly LoadedSkill[], cwd: string): void {
		this.byName.clear();
		for (const skill of categorizeSkills(skills, cwd)) {
			this.byName.set(skill.name, skill);
		}
	}
}
