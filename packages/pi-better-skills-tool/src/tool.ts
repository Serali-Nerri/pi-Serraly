import { defineTool } from "@earendil-works/pi-coding-agent";
import { compile, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { runSkills } from "./catalog.js";
import type { LoadedSkill } from "./discovery.js";

const SkillsParameters = obj({
	command: opt(str({ description: "list or read" })),
});
const checkParameters = compile(SkillsParameters).check;
type SkillsParameters = Static<typeof SkillsParameters>;

export interface SkillsToolOptions {
	globalRoot?: string;
	getLoadedSkills(): readonly LoadedSkill[];
}

export function prepareSkillsCodeModeInput(input: unknown): SkillsParameters {
	if (
		input === undefined ||
		(input !== null &&
			typeof input === "object" &&
			Object.getPrototypeOf(input) === Object.prototype &&
			Reflect.ownKeys(input).length === 0)
	)
		return {};
	if (typeof input !== "string")
		throw new Error(
			'Expected a string command or no arguments: tools.skills() for discovery, tools.skills("read <skill>") to read',
		);
	return { command: input };
}

export function createSkillsTool(options: SkillsToolOptions) {
	if (typeof options?.getLoadedSkills !== "function")
		throw new TypeError(
			"createSkillsTool requires a getLoadedSkills function that returns Pi's loaded skills.",
		);
	return defineTool({
		name: "skills",
		label: "Skills",
		description: "Load skill instructions and references",
		promptGuidelines: [
			"skills: Read always-applicable and task-relevant skills before work",
		],
		parameters: SkillsParameters,
		prepareArguments(params = {}): SkillsParameters {
			if (typeof params === "string") return { command: params };
			if (!checkParameters(params))
				throw new Error(
					"Invalid arguments. Call skills({}) to see the catalog and usage.",
				);
			return params;
		},
		async execute(
			_toolCallId,
			params: SkillsParameters,
			_signal,
			_onUpdate,
			ctx,
		) {
			const { output, skillReads } = runSkills(
				params.command ?? "",
				options.getLoadedSkills(),
				ctx.cwd,
				options.globalRoot,
			);
			return {
				content: [{ type: "text", text: output }],
				details: { skillReads },
			};
		},
	});
}
