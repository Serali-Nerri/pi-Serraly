import { isWithin } from "../shared/skill-files.js";
import { basename, dirname } from "node:path";
import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent";
import {
	type CatalogSkill,
	categorizeSkills,
	type LoadedSkill,
} from "../discovery.js";

export class SkillIndex {
	private sources: ReadonlyMap<string, readonly Skill[]> = new Map();
	private initial: readonly Skill[] = [];
	private loadedSkills: readonly Skill[] = [];
	private readonly byName = new Map<string, CatalogSkill>();
	private host:
		| { pi: Pick<ExtensionAPI, "getCommands">; cwd: string; key?: string }
		| undefined;

	refreshFromHost(pi: Pick<ExtensionAPI, "getCommands">, cwd: string): void {
		this.sources = new Map();
		this.initial = [];
		this.loadedSkills = [];
		this.host = { pi, cwd };
		this.refreshHostMentions();
	}

	updateFromSystemPrompt(skills: readonly Skill[], cwd: string): void {
		this.host = undefined;
		this.initial = skills;
		this.loadedSkills = this.withChanges(skills);
		this.replaceMentions(this.loadedSkills, cwd);
	}

	updateSources(
		sources: ReadonlyMap<string, readonly Skill[]>,
		cwd: string,
	): void {
		this.sources = sources;
		if (this.host) {
			delete this.host.key;
			this.refreshHostMentions();
		} else {
			this.loadedSkills = this.withChanges(this.initial);
			this.replaceMentions(this.loadedSkills, cwd);
		}
	}

	private withChanges<T extends LoadedSkill>(
		initial: readonly T[],
	): (T | Skill)[] {
		if (!this.sources.size) return [...initial];
		const changedRoots = [...this.sources.keys()];
		// Preserve Pi's winners (including explicit paths) ahead of new names.
		const byName = new Map<string, T | Skill>();
		const byPath = new Map<string, Skill>();
		for (const skills of this.sources.values()) {
			for (const skill of skills) byPath.set(skill.filePath, skill);
		}
		for (const skill of initial) {
			const replacement = byPath.get(skill.filePath);
			if (
				!replacement &&
				skill.sourceInfo?.source === "auto" &&
				// Pi's directory loader covers SKILL.md packages and top-level Markdown files.
				changedRoots.some(
					(root) =>
						root === skill.baseDir ||
						(basename(skill.filePath) === "SKILL.md" &&
							isWithin(root, skill.filePath)),
				)
			)
				continue;
			const current = replacement ?? skill;
			byName.set(current.name, current);
		}
		for (const skill of byPath.values()) {
			if (!byName.has(skill.name)) byName.set(skill.name, skill);
		}
		return [...byName.values()];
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
		this.replaceMentions(this.withChanges(skills), this.host.cwd);
		this.host.key = key;
	}

	private replaceMentions(skills: readonly LoadedSkill[], cwd: string): void {
		this.byName.clear();
		for (const skill of categorizeSkills(skills, cwd)) {
			this.byName.set(skill.name, skill);
		}
	}
}
