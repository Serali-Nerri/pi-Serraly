// Texts people read in howaboua.skills.

import { skillsPlugin } from "./plugin.ts";

export const messages = skillsPlugin.messages({
	en: {
		kindTitle: "Skills",
		tickUse: "Use",
		tickConfigure: "Configure",
		enabled: "Use compact skill catalog",
		enabledLine:
			"List the skills enabled in Roam and read their instructions and references on demand.",
	},
});
