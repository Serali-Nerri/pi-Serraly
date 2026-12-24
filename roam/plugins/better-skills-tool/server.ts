// Server facet of howaboua.skills: persists `SkillsSettingsKind` configuration.

import { bool, defineFacet, obj } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { DEFAULT_SKILLS_CONFIG, SkillsSettingsKind } from "./contract.ts";
import { skillsPlugin } from "./plugin.ts";
import { inheritedSettings } from "./shared/roam-settings/inherited.ts";

const SkillsConfigSchema = obj({
	enabled: bool(),
});

const SettingsValue = skillsPlugin.thingValue(SkillsSettingsKind, "config", {
	version: 3,
	migrate(old, from) {
		if (
			(from !== 1 && from !== 2) ||
			!old ||
			typeof old !== "object" ||
			Array.isArray(old)
		)
			throw new Error("Invalid settings migration");
		return {
			enabled: old["enabled"] !== false,
		};
	},
	schema: SkillsConfigSchema,
	empty: { ...DEFAULT_SKILLS_CONFIG },
});

export default defineFacet((host, _self) => {
	thingServer(host, SkillsSettingsKind, {
		values: [SettingsValue],
		making: async (made, ctx) => {
			await SettingsValue.start(
				made.thing,
				await inheritedSettings(
					SkillsSettingsKind,
					made,
					DEFAULT_SKILLS_CONFIG,
					ctx,
				),
				ctx,
			);
		},
		implement: ({ thing, self }) => {
			const settings = SettingsValue.at(self, thing);
			return {
				enabled: () => self.derive([settings.value], ([s]) => s.enabled),
				setEnabled: async ({ enabled }, ctx) => {
					await settings.update((draft) => {
						draft.enabled = enabled;
						return draft;
					}, ctx);
					return enabled;
				},
			};
		},
	});
});
