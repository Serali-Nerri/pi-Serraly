import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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

const REGISTRATION_KEY = Symbol.for(
	"@howaboua/pi-better-skills-tool.registered",
);
const CODE_MODE_PACKAGE = "@thelya/pi-codex-conversion";
const CODE_MODE_MODULE = `${CODE_MODE_PACKAGE}/code-mode`;

export default async function skillsExtension(pi: ExtensionAPI): Promise<void> {
	const sharedState = pi.events as typeof pi.events & {
		[REGISTRATION_KEY]?: object;
	};
	if (sharedState[REGISTRATION_KEY]) return;
	const owner = {};
	sharedState[REGISTRATION_KEY] = owner;

	const index = new SkillIndex();
	const wrapAutocomplete = createMentionAutocomplete(index);
	const skillCommandGuard = createSkillCommandGuard();
	let activeRunSkillMode: string | null = null;
	registerSkillModeCommand(pi, index);
	pi.on("session_start", (_event, ctx) => {
		activeRunSkillMode = null;
		skillCommandGuard.reset();
		index.refreshFromHost(pi, ctx);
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
	pi.on("before_agent_start", (event, ctx) => {
		const options = event.systemPromptOptions;
		index.updateFromSystemPrompt(options.skills, ctx.cwd);
		const activeMode = readActiveSkillMode(ctx.sessionManager.getBranch());
		const section = activeMode
			? formatSkillModeSection(index, activeMode)
			: undefined;
		syncSkillModeStatus(ctx, index, Boolean(section));
		if (section) {
			options.sections[SKILL_MODE_SECTION_NAME] = section;
			activeRunSkillMode = activeMode;
		} else {
			delete options.sections[SKILL_MODE_SECTION_NAME];
			activeRunSkillMode = null;
		}
		options.skills = [];
		delete options.sections["skills"];
		delete options.sections["skill_catalog"];
		if (options.forceSystemPrompt !== undefined) {
			options.forceSystemPrompt = options.forceSystemPrompt.replace(
				/<(skills|skill_catalog|skill_mode)>[\s\S]*?<\/\1>/g,
				"",
			);
			if (section)
				options.forceSystemPrompt += `\n\n<${SKILL_MODE_SECTION_NAME}>\n${section}\n</${SKILL_MODE_SECTION_NAME}>`;
		}
		if (event.messageType !== "user") return;
		const message = createMentionMessage(
			index,
			event.prompt,
			activeRunSkillMode,
		);
		if (message) return { message };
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
		if (sharedState[REGISTRATION_KEY] === owner)
			delete sharedState[REGISTRATION_KEY];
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
				discovery: "help",
				prepareInput: prepareSkillsCodeModeInput,
				usage: "tools.skills() // discover skills and calling syntax",
			}),
		]);
	} catch (error) {
		if (isMissingCodeModeExtension(error)) return undefined;
		if (isOutdatedCodeModeExtension(error)) {
			throw new Error(
				"Update " +
					CODE_MODE_PACKAGE +
					" to 5.2.0 or newer to use Better Skills with it",
				{ cause: error },
			);
		}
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

function isOutdatedCodeModeExtension(error: unknown): boolean {
	if (
		!error ||
		typeof error !== "object" ||
		!("code" in error) ||
		!("message" in error) ||
		typeof error.message !== "string"
	)
		return false;
	return (
		(error.code === "ERR_PACKAGE_PATH_NOT_EXPORTED" ||
			error.code === "ERR_UNSUPPORTED_DIR_IMPORT") &&
		(error.message.includes(CODE_MODE_MODULE) ||
			(error.message.includes("Package subpath './code-mode'") &&
				error.message.includes(CODE_MODE_PACKAGE)))
	);
}
