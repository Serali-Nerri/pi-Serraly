import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { catalogUpdate } from "./src/catalog-updates.js";
import { watchSkillSources } from "./src/live-skills.js";
import { claimOnlyCopy } from "./src/shared/only-copy/claim.js";
import { promptCatalog } from "./src/catalog.js";
import { createMentionAutocomplete } from "./src/mentions/autocomplete.js";
import {
	createMentionMessage,
	deliverStreamingMentions,
} from "./src/mentions/delivery.js";
import { SkillIndex } from "./src/mentions/index-store.js";
import { registerMentionRenderer } from "./src/mentions/renderer.js";
import { createSkillCommandGuard } from "./src/mentions/slash-guard.js";
import {
	registerSkillModeCommand,
	syncSkillModeStatus,
} from "./src/mode/command.js";
import {
	formatSkillModeSection,
	readActiveSkillMode,
	SKILL_MODE_SECTION_NAME,
} from "./src/mode/state.js";
import { createSkillsTool, prepareSkillsCodeModeInput } from "./src/tool.js";

export { createSkillsTool, prepareSkillsCodeModeInput } from "./src/tool.js";

const CODE_MODE_PACKAGE = "@thelya/pi-codex-conversion";
const CODE_MODE_MODULE = `${CODE_MODE_PACKAGE}/code-mode`;

export default async function skillsExtension(pi: ExtensionAPI): Promise<void> {
	if (!claimOnlyCopy(pi, "@howaboua/pi-better-skills-tool")) return;

	let watch: ReturnType<typeof watchSkillSources>;
	const index = new SkillIndex();
	const wrapAutocomplete = createMentionAutocomplete(index);
	const skillCommandGuard = createSkillCommandGuard();
	let activeRunSkillMode: string | null = null;
	registerSkillModeCommand(pi, index);
	pi.on("session_start", (_event, ctx) => {
		activeRunSkillMode = null;
		skillCommandGuard.reset();
		index.refreshFromHost(pi, ctx.cwd);
		watch = watchSkillSources(ctx, (sources) =>
			index.updateSources(sources, ctx.cwd),
		);
		if (ctx.hasUI) ctx.ui.addAutocompleteProvider(wrapAutocomplete);
		syncSkillModeStatus(ctx, index);
	});
	pi.on("session_tree", (_event, ctx) => {
		syncSkillModeStatus(ctx, index);
	});
	pi.on("agent_settled", () => {
		activeRunSkillMode = null;
	});
	pi.on("input", skillCommandGuard.guardInput);
	pi.on("input", (event) =>
		deliverStreamingMentions(index, event, activeRunSkillMode),
	);
	pi.on("message_end", skillCommandGuard.restoreUserMessage);
	pi.on("before_agent_start", async (event, ctx) => {
		watch?.flush();
		const options = event.systemPromptOptions;
		index.updateFromSystemPrompt(options.skills, ctx.cwd);
		const activeMode = readActiveSkillMode(ctx.sessionManager.getBranch());
		const section = activeMode
			? await formatSkillModeSection(index, activeMode)
			: undefined;
		syncSkillModeStatus(ctx, index, Boolean(section));
		if (section) {
			options.sections[SKILL_MODE_SECTION_NAME] = section;
			activeRunSkillMode =
				options.forceSystemPrompt === undefined ? activeMode : null;
		} else {
			delete options.sections[SKILL_MODE_SECTION_NAME];
			activeRunSkillMode = null;
		}
		const skills = options.skills;
		if (skills.length) {
			// Pi resolves setActiveTools after all start hooks. Keep earlier sections
			// lazy too, so their fallback sees the same final selection.
			const { sections } = options;
			const previous = Object.getOwnPropertyDescriptor(sections, "skills");
			let override: string | undefined;
			Object.defineProperty(sections, "skills", {
				configurable: true,
				enumerable: true,
				get() {
					if (override !== undefined) return override;
					if (options.selectedTools.includes("skills"))
						return promptCatalog(skills, ctx.cwd);
					return previous?.get?.call(sections) ?? previous?.value;
				},
				set(value: string) {
					override = value;
				},
			});
		}
		if (event.messageType !== "user") return;
		const message = await createMentionMessage(
			index,
			event.prompt,
			activeRunSkillMode,
		);
		if (message) return { message };
	});
	pi.on("before_agent_start", (_event, ctx) => {
		if (watch) return catalogUpdate(pi, ctx, index.getLoadedSkills());
	});
	const tool = createSkillsTool({
		getLoadedSkills: () => index.getLoadedSkills(),
	});
	pi.registerTool(tool);
	registerMentionRenderer(pi);

	const registration = await registerSkillsInCodeMode(pi, tool);
	pi.on("session_shutdown", () => {
		activeRunSkillMode = null;
		skillCommandGuard.reset();
		registration?.unregister();
		watch?.close();
		watch = undefined;
	});
}

async function registerSkillsInCodeMode(
	pi: ExtensionAPI,
	tool: ReturnType<typeof createSkillsTool>,
) {
	try {
		const { adaptToolForCodeMode, registerCodeModeExtensionTools } =
			await import("@thelya/pi-codex-conversion/code-mode");
		return registerCodeModeExtensionTools(pi, () => [
			adaptToolForCodeMode(tool, {
				kind: "freeform",
				usage: "tools.skills(command?: string)",
				inputOptional: true,
				prepareInput: prepareSkillsCodeModeInput,
			}),
		]);
	} catch (error) {
		if (isMissingCodeModeExtension(error)) return undefined;
		throw error;
	}
}

function isMissingCodeModeExtension(error: unknown): boolean {
	if (
		!error ||
		typeof error !== "object" ||
		!("code" in error) ||
		!("message" in error) ||
		typeof error.message !== "string"
	)
		return false;
	if (
		error.code !== "ERR_MODULE_NOT_FOUND" &&
		error.code !== "MODULE_NOT_FOUND"
	)
		return false;
	const missing = error.message.match(
		/Cannot find (?:package|module) ['"]([^'"]+)['"]/,
	)?.[1];
	return missing === CODE_MODE_PACKAGE || missing === CODE_MODE_MODULE;
}
