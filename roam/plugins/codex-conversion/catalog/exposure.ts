import type { Agent } from "@earendil-works/pi-roam/v1/worker";
import type { CatalogueRow, ToolExposure } from "../contract.ts";
import { PSYCHOSCRIPT_ENVIRONMENT } from "../shared/execution-copy.ts";
import {
	cellReferences,
	directSignature,
	mediaToolName,
	patchToolName,
	reasoningToolName,
	rolloverToolName,
	summary,
	translate,
} from "./translation.ts";

import type { ToolPresentations } from "../tool-presentation.ts";
import { shellContracts } from "../shell/command.ts";

const directTools = new Set([
	patchToolName,
	mediaToolName,
	reasoningToolName,
	"pi__docs__tools__list",
	"pi__docs__tools__read",
]);
// Match registrations, not aliases: another plugin can claim a short name.
const hiddenFamilies = new Set([
	"pi__canvas__board",
	"pi__coding__project",
	"pi__control__plugins",
	"pi__control__tools",
	"pi__docs__tools",
	"pi__harness__codemode",
	"pi__harness__places",
	"pi__mcp__files",
	"pi__mcp__server",
	"pi__prompt__agents_files",
	"pi__prompt__instructions",
	"pi__prompt__skills",
	"pi__prompt__templates",
	"pi__providers__model_provider",
	"pi__public_address__address",
	"pi__sessions__defaults",
	"pi__sessions__session",
	"pi__terminals__tools",
	"pi__vcs__tools",
]);
function initial(id: string, presentations?: ToolPresentations) {
	const preferred = presentations?.get(id)?.exposure;
	if (preferred) return preferred;
	if (directTools.has(id)) return "direct";
	const family = id.slice(0, id.lastIndexOf("__"));
	return hiddenFamilies.has(family) ? "hidden" : "deferred";
}
function exposure(
	modes: ToolExposure,
	id: string,
	presentations?: ToolPresentations,
) {
	return Object.hasOwn(modes, id) ? modes[id] : initial(id, presentations);
}
export function advertised(
	modes: ToolExposure,
	id: string,
	presentations?: ToolPresentations,
) {
	const mode = exposure(modes, id, presentations);
	return mode === "direct" || mode === "deferred";
}
export function toolCatalogue(
	callable: Agent["callable"],
	presentations: ToolPresentations,
): CatalogueRow[] {
	return Array.from(
		translate(
			callable.filter((tool) => tool.name !== rolloverToolName),
			presentations,
		).values(),
		({ name, grouped, members }) => ({
			name,
			grouped,
			members: members.map((tool) => ({
				id: tool.name,
				initial: initial(tool.name, presentations),
				signature: directSignature(name, grouped, tool),
			})),
		}),
	);
}
export function discovery(
	callable: Agent["callable"],
	allowShell: boolean,
	modes: ToolExposure,
	presentations: ToolPresentations,
) {
	const routes = translate(
		callable.filter((tool) => tool.name !== rolloverToolName),
		presentations,
	);
	const cellNames = cellReferences(routes);
	const references = (name: string, args?: string) => {
		if (!advertised(modes, name, presentations)) return;
		for (const route of routes.values()) {
			if (!route.members.some((member) => member.name === name)) continue;
			const tool = "tools." + route.name;
			if (!route.grouped) return args ? tool + "({" + args + "})" : tool;
			return (
				tool +
				'({action:"' +
				name.split("__").at(-1) +
				'",' +
				(args ?? "…") +
				"})"
			);
		}
	};
	let reasoning: string | undefined;
	const signatures: string[] = [],
		groups: string[] = [],
		deferred: string[] = [];
	for (const route of routes.values()) {
		let listed = false;
		for (const tool of route.members) {
			const mode = exposure(modes, tool.name, presentations);
			if (mode === "deferred") listed = true;
			else if (mode === "direct") {
				const call = directSignature(route.name, route.grouped, tool);
				if (tool.name === reasoningToolName)
					reasoning = call + "\n" + tool.description;
				else
					signatures.push(
						call +
							"; " +
							cellNames(summary(tool.description)) +
							// Not every model has seen this patch format.
							(tool.name === patchToolName
								? '. Unsure of syntax→text(api("' + route.name + '"))'
								: ""),
					);
			}
		}
		if (listed) (route.grouped ? groups : deferred).push(route.name);
	}
	if (allowShell) {
		for (const tool of shellContracts)
			signatures.push(directSignature(tool.name, false, tool));
		signatures.push(
			"Filter large output at source. tty:true for input. Shell exits auto-reported; don’t poll. session_id→write_stdin, not wait. Stop: only session_id and terminate:true",
		);
	}
	const prompt = [
		PSYCHOSCRIPT_ENVIRONMENT,
		"exec: await tools.NAME(args); text(value)→output. Direct signatures:",
		...signatures,
		groups.length
			? "Groups: " + groups.join(", ") + ". Call with {action,...args}"
			: "",
		deferred.length ? "Deferred: " + deferred.join(", ") : "",
		"Call known signatures directly. All callable names: text(api()). Search ALL_TOOLS by name or description. Deferred: text(api(name)). Group actions: text(api(group)). Full action contract: text(api(group,action))",
	]
		.filter(Boolean)
		.join("\n");
	return { prompt, references, reasoning };
}
