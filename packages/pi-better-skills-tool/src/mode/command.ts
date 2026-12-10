import { existsSync } from "node:fs";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { fuzzyFilter } from "@earendil-works/pi-tui";
import type { SkillIndex } from "../mentions/index-store.js";
import { openSkillModePicker } from "./picker.js";
import {
	readActiveSkillMode,
	SKILL_MODE_ENTRY_TYPE,
	SKILL_MODE_STATUS_KEY,
} from "./state.js";

export function syncSkillModeStatus(
	ctx: ExtensionContext,
	index: Pick<SkillIndex, "resolveByName">,
	availableOverride?: boolean,
): void {
	if (!ctx.hasUI) return;
	const active = readActiveSkillMode(ctx.sessionManager.getBranch());
	if (!active) {
		ctx.ui.setStatus(SKILL_MODE_STATUS_KEY, undefined);
		return;
	}
	const skill = index.resolveByName(active);
	const available =
		availableOverride ?? Boolean(skill && existsSync(skill.filePath));
	ctx.ui.setStatus(
		SKILL_MODE_STATUS_KEY,
		available
			? ctx.ui.theme.fg("accent", `mode: ${active}`)
			: ctx.ui.theme.fg("warning", `mode: ${active} (missing)`),
	);
}

export function registerSkillModeCommand(
	pi: ExtensionAPI,
	index: SkillIndex,
): void {
	pi.registerCommand("skill-mode", {
		description:
			"Pin a skill to the current branch, or turn off the active skill mode",
		getArgumentCompletions(prefix) {
			const query = prefix.trim().toLowerCase();
			if (/\s/.test(query)) return null;
			const skills = index
				.listForUserMention()
				.map(({ name, description }) => ({
					value: name,
					label: name,
					description,
				}))
				.sort((a, b) => a.label.localeCompare(b.label, "en"));
			const candidates = [
				{
					value: "off",
					label: "off",
					description: "Turn off active skill mode",
				},
				...skills,
			];
			const items = query
				? fuzzyFilter(candidates, query, ({ label }) => label)
				: candidates;
			return items.length ? items : null;
		},
		async handler(args, ctx) {
			index.updateFromSystemPrompt(
				ctx.getSystemPromptOptions().skills ?? [],
				ctx.cwd,
			);
			const name = args.trim();
			if (!name) {
				const active = readActiveSkillMode(ctx.sessionManager.getBranch());
				if (ctx.mode !== "tui") {
					ctx.ui.notify(
						active ? `Skill mode: ${active}` : "Skill mode: off",
						"info",
					);
					return;
				}
				const skills = index.listForUserMention();
				if (!skills.length && !active) {
					ctx.ui.notify("No skills available for skill mode.", "warning");
					return;
				}
				const selected = await openSkillModePicker(ctx, skills, active);
				if (selected !== undefined) applyMode(selected);
				return;
			}
			if (/\s/.test(name)) {
				ctx.ui.notify("Usage: /skill-mode [<skill-name>|off]", "warning");
				return;
			}
			if (name === "off") {
				applyMode(null);
				return;
			}
			const lookupName = name.startsWith("$") ? name.slice(1) : name;
			const skill = lookupName ? index.resolveByName(lookupName) : undefined;
			if (!skill || !existsSync(skill.filePath)) {
				ctx.ui.notify(
					`Skill "${name}" is not loaded. Active mode unchanged.`,
					"warning",
				);
				return;
			}
			applyMode(skill.name);

			function applyMode(next: string | null): void {
				pi.appendEntry(SKILL_MODE_ENTRY_TYPE, next);
				syncSkillModeStatus(ctx, index);
				const message = next ? `Skill mode: ${next}` : "Skill mode: off";
				ctx.ui.notify(
					ctx.isIdle() ? message : `${message} (takes effect on next turn)`,
					"info",
				);
			}
		},
	});
}
