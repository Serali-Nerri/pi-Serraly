// Public contract of howaboua.skills: settings kind controlling progressive skill discovery.

import {
	admin,
	agentTool,
	bool,
	editor,
	type IdOf,
	method,
	obj,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import type { MentionTypeName } from "@earendil-works/pi-roam/v1/mentions";
import { AgentTools } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { skillsPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const SKILL_MENTION = "pi.prompt.skill" as MentionTypeName;
export const DEFAULT_SKILLS_CONFIG = { enabled: true } as const;

/** Progressive skills settings kind (`howaboua.skills.settings`), overridable per workspace/session. */
export const SkillsSettingsKind = skillsPlugin.thing("settings", {
	implements: AgentTools,
	version: 3,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: {
		enabled: bool(),
	},
	methods: {
		setEnabled: method(obj({ enabled: bool() }), bool()),
	},
	ticks: {
		use: {
			label: messages.message("tickUse"),
			for: "agents",
			gives: ["enabled"],
			atLeast: viewer,
		},
		configure: {
			label: messages.message("tickConfigure"),
			for: "people",
			gives: ["enabled", "setEnabled"],
			atLeast: editor,
		},
	},
	input: obj({}),
	seed: { name: "Howaboua Skills", input: {} },
});

export type SkillsSettingsId = IdOf<typeof SkillsSettingsKind>;
export const SkillsSettingsId = str<SkillsSettingsId>();

/** Name of the worker tool exposed by `SkillsSettingsKind`. */
export const SKILLS_TOOL_NAME = agentTool(SkillsSettingsKind.name, "skills");
