// Source paths are relative to the checkout; destinations are inside each package.
export const sharedSources = new Map();
for (const name of [
	"agent-comms",
	"better-skills-tool",
	"codex-conversion",
	"github-watch",
]) {
	const pi = new Map([["shared/" + name, ""]]);
	const roam = new Map(pi);
	if (name === "agent-comms" || name === "better-skills-tool") {
		pi.set("pi/shared/only-copy", "only-copy");
		roam.set(
			"roam/plugins/codex-conversion/tool-presentation.ts",
			"tool-presentation.ts",
		);
	}
	if (name === "agent-comms" || name === "codex-conversion") {
		pi.set("pi/shared/recommended", "recommended");
		roam.set("shared/roam-recommended", "roam-recommended");
	}
	if (name === "agent-comms")
		roam.set("shared/agent-comms-core", "agent-comms-core");
	else roam.set("shared/roam-settings", "roam-settings");
	if (name === "codex-conversion") {
		pi.set("shared/persistent", "persistent");
		pi.set("pi/shared/persistent-mode", "persistent-mode");
		roam.set("shared/persistent", "persistent");
		roam.set("shared/roam-persistent", "roam-persistent");
	}
	sharedSources.set("pi/extensions/" + name, pi);
	sharedSources.set("roam/plugins/" + name, roam);
}

export function sharedTarget(workspace) {
	return workspace.startsWith("roam/plugins/") ? "shared" : "src/shared";
}
