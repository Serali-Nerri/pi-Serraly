import {
	checkValue,
	type Context,
	contribute,
	defineFacet,
	described,
	type JsonValue,
	obj,
	opt,
	parentPath,
	str,
	unknown,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SkillsKind } from "@earendil-works/pi-roam/v1/prompt";
import {
	chord,
	defineExtension,
	wrapSection,
} from "@earendil-works/pi-roam/v1/worker";
import {
	againWhen,
	defineTool,
	HarnessPlugins,
	SessionHarness,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	type MentionExpanderEntry,
	type ExpandAt,
	MentionExpanders,
} from "@earendil-works/pi-roam/v1/worker/mentions";
import { nativeCatalog } from "./catalog/discovery.ts";
import { EnvironmentSkills } from "./catalog/environment.ts";
import {
	SKILL_MENTION,
	SKILLS_TOOL_NAME,
	SkillsSettingsKind,
} from "./contract.ts";
import { skillsPlugin } from "./plugin.ts";
import { catalogPage, MAX_OUTPUT_BYTES, runSkills } from "./shared/command.ts";
import type { CatalogSkill, SkillCatalog } from "./shared/discovery.ts";
import {
	SKILLS_COMMAND,
	SKILLS_DESCRIPTION,
	SKILLS_USAGE,
} from "./shared/tool-copy.ts";
import { PccToolPresentation } from "./shared/tool-presentation.ts";

const usage = "Skill command: " + SKILLS_USAGE;

// Roam omits mention-only skills from its prompt. Never guess a path or search other roots.
async function mentionedSkill(
	name: string,
	entry: MentionExpanderEntry,
	at: ExpandAt,
	context: Context,
): Promise<CatalogSkill | undefined> {
	if (checkValue(entry.type.subject, { name }) !== undefined) return undefined;
	const budget = { bytes: MAX_OUTPUT_BYTES, lines: 2000, images: 0 };
	const result = await chord(
		(ctx) => entry.worker.expand({ name }, at, budget, ctx),
		context,
	);
	if (result.kind !== "expanded") return undefined;
	const path = result.attributes.find(([key]) => key === "path")?.[1];
	const directory = path && parentPath(path);
	if (!path || !directory) return undefined;
	return {
		name,
		path,
		directory,
		description: "",
		category: undefined,
		disableModelInvocation: true,
	};
}

export default defineFacet((host, self) => {
	contribute(host, skillsPlugin.id("pcc-tools"), (part) => {
		part.contribute(PccToolPresentation, {
			[SKILLS_TOOL_NAME]: { exposure: "direct" },
		});
	});

	self.contribute(HarnessPlugins, [
		defineExtension({
			name: skillsPlugin.id("catalog"),
			wraps: [
				wrapSection("skills", (native) => ({
					...native,
					async render(input, context) {
						const text = await native.render(input, context);
						const { agent, env } = input;
						if (
							!text ||
							!env ||
							![...agent.callable, ...agent.tools].some(
								(tool) => tool.name === SKILLS_TOOL_NAME,
							)
						)
							return text;
						const skills = await nativeCatalog(text, env, context);
						return skills ? catalogPage(skills, usage) : text;
					},
				})),
			],
		}),
	]);

	contribute(host, skillsPlugin.id("worker"), (object) => {
		const harness = object.registry(SessionHarness);
		const expanders = object.registry(MentionExpanders);
		thingHarness(object, SkillsSettingsKind, (things, objects) => {
			const nearest = things.at(-1);
			const use = nearest ? withTicks(nearest.ref, "use") : undefined;
			if (!use) return {};
			const again = againWhen([use.enabled], (v) => v);
			if (!use.enabled.value) return { again };

			const tool = defineTool({
				name: SKILLS_TOOL_NAME,
				description: SKILLS_DESCRIPTION,
				parameters: obj({ command: opt(described(str(), SKILLS_COMMAND)) }),
				structuredOutputSchema: unknown(),
				replay: "safe",
				outputLimits: {
					maxBytes: MAX_OUTPUT_BYTES,
					maxLines: Number.MAX_SAFE_INTEGER,
				},
				async execute(args, api, context) {
					const env = api.env;
					if (!env)
						throw new Error(
							"skills requires the conversation's filesystem environment",
						);
					const agent = await api.agent(context);
					const native = agent.extensions
						.find((extension) => extension.name === SkillsKind.name)
						?.sections?.find((section) => section.key === "skills");
					const conversationId = api.conversationId;
					const text = await native?.render(
						{ agent, env, conversationId, read: api, shown: {} },
						context,
					);
					const skills = text ? await nativeCatalog(text, env, context) : [];
					if (!skills)
						throw new Error(
							"Cannot read this skill catalog. Use the original skill paths in the prompt.",
						);

					const catalog: SkillCatalog = {
						skills,
						async lookup(name) {
							const open = harness.value;
							const entry = expanders.value.get(SKILL_MENTION)?.value;
							if (!open || open.closing || !entry) return undefined;
							const conversation = conversationKey(conversationId);
							return mentionedSkill(
								name,
								entry,
								{
									objects,
									conversation,
									async tools(ctx) {
										const location = await open.location(conversation, ctx);
										if (!location) return undefined;
										const current = await open.env(location, ctx);
										if (
											!current ||
											current.id !== env.id ||
											current.cwd !== env.cwd
										)
											return undefined;
										return { location, env };
									},
									envAt: (location, ctx) => open.env(location, ctx),
								},
								context,
							);
						},
					};
					const { output, skillReads } = await runSkills(
						args.command ?? "",
						new EnvironmentSkills(env, context),
						catalog,
						usage,
					);
					return {
						output: [{ type: "text" as const, text: output }],
						structuredOutput: output as JsonValue,
						details: { skillReads } as JsonValue,
					};
				},
			});
			return {
				description: "Skill catalog and on-demand instructions",
				tools: [tool],
				again,
			};
		});
	});
});
