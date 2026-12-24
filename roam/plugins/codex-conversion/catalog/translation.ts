import type { Agent } from "@earendil-works/pi-roam/v1/worker";
import type { JsonObject } from "@earendil-works/pi-roam/v1";
import { signature } from "./signature.ts";
import type { ToolPresentations } from "../tool-presentation.ts";

type Native = Agent["callable"][number];
export const replaced = new Set(["read", "write", "edit", "bash"]);
export function providerViewer(
	{ callable, model }: Pick<Agent, "callable" | "model">,
	presentations: ToolPresentations,
) {
	return (
		model &&
		callable.find((tool) =>
			presentations
				.get(tool.name)
				?.viewMediaFor?.(model.provider, model.modelId),
		)
	);
}

export function cellRegistrations(
	agent: Agent,
	presentations: ToolPresentations,
	reasoningAvailable: boolean,
) {
	const viewer = providerViewer(agent, presentations);
	// Preserve the registration pinned by saved cells. PCC's viewer calls the
	// provider through Durable; expose that provider's narrower argument shape.
	const delegate =
		viewer && agent.callable.some((t) => t.name === mediaToolName);
	const tools = agent.callable.filter(
		(t) =>
			(!presentations.get(t.name)?.viewMediaFor ||
				(!delegate && t === viewer)) &&
			(reasoningAvailable || t.name !== reasoningToolName) &&
			!replaced.has(t.name) &&
			// Roam observes a one-shot subagent's reply only as a top-level result.
			(t.name !== "reply" ||
				t.description !==
					"Gives your result to the agent that started you, in the shape it asked for, and ends your work after this step. Call it once, when you are done."),
	);
	const namespaces = new Map<string, Native["namespace"]>();
	for (const extension of agent.extensions)
		for (const tool of extension.tools ?? [])
			if (!namespaces.has(tool.name))
				namespaces.set(tool.name, tool.namespace ?? extension.namespace);
	return tools.map((tool) => {
		const namespace = tool.namespace ?? namespaces.get(tool.name);
		return {
			...tool,
			...(namespace ? { namespace } : {}),
			...(delegate && tool.name === mediaToolName
				? { parameters: viewer.parameters, description: viewer.description }
				: {}),
		};
	});
}
/** Callable in a cell but never advertised there. The model is offered it directly. */
export const rolloverToolName = "new_context";
export const reasoningToolName = "howaboua__pcc__settings__change_reasoning";
export const patchToolName = "howaboua__pcc__settings__apply_patch";
export const mediaToolName = "howaboua__pcc__settings__view_media";
export type Route = {
	name: string;
	members: readonly Native[];
	grouped: boolean;
};
const reserved = new Set([
	...replaced,
	"exec_command",
	"write_stdin",
	"then",
	"constructor",
	"prototype",
	"__proto__",
	"shell",
	"exec",
	"wait",
	"notebook",
]);
const leaf = (name: string) => name.split("__").at(-1) ?? name;
const identifier = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name);

// Name each family from its plugin. A second family of the same name gets
// the kind as well. No alias may hide an actual registration.
const generic = new Set([
	"make",
	"list",
	"get",
	"set",
	"config",
	"configure",
	"run",
	"status",
	"open",
	"close",
	"start",
	"stop",
	"remove",
	"create",
	"delete",
	"update",
	"search",
	"send",
	"help",
	"cancel",
	"tools",
	...reserved,
]);
function canGroup(tool: Native) {
	const p = tool.parameters as JsonObject;
	return (
		p["type"] === "object" &&
		p["properties"] &&
		typeof p["properties"] === "object" &&
		!("action" in p["properties"]) &&
		!p["oneOf"] &&
		!p["anyOf"] &&
		!p["allOf"] &&
		!p["$ref"]
	);
}

type Proposal = { members: Native[]; grouped: boolean; choices: string[] };
function propose(
	family: string,
	members: Native[],
	presentations: ToolPresentations,
): Proposal[] {
	const [, plugin, ...kind] = family.split("__");
	if (!plugin)
		return members.map((t) => ({
			members: [t],
			grouped: false,
			choices: [t.name],
		}));
	const prefix = family.split("__").slice(1).join("_");
	const scoped = family.replaceAll("__", "_");
	const combine = members.length > 1 && family !== "howaboua__pcc__settings";
	if (combine && members.every(canGroup)) {
		const short =
			plugin === "tools"
				? kind.length
					? kind.join("_") + "_tools"
					: scoped
				: plugin;
		return [{ members, grouped: true, choices: [short, prefix, scoped] }];
	}
	return members.map((t) => {
		const action = leaf(t.name);
		const short =
			presentations.get(t.name)?.alias ??
			(combine
				? plugin + "_" + action
				: generic.has(action)
					? prefix + "_" + action
					: action);
		return {
			members: [t],
			grouped: false,
			choices: [short, prefix + "_" + action, scoped + "_" + action],
		};
	});
}

export function translate(
	callable: Agent["callable"],
	presentations: ToolPresentations = new Map(),
) {
	const families = new Map<string, Native[]>();
	const proposals: Proposal[] = [];
	const native = new Set(callable.map((t) => t.name));
	for (const tool of callable) {
		const parts = tool.name.split("__");
		const family = parts.length >= 3 ? parts.slice(0, -1).join("__") : "";
		if (presentations.get(tool.name)?.alias) {
			proposals.push(...propose(family, [tool], presentations));
			continue;
		}
		const siblings = families.get(family) ?? [];
		siblings.push(tool);
		families.set(family, siblings);
	}
	for (const [family, members] of families)
		proposals.push(...propose(family, members, presentations));
	const routes = new Map<string, Route>();
	// Resolve ties together, not by registration order. Every surviving choice
	// must be unique at its tier and not taken by a higher-priority alias.
	let pending = proposals;
	for (const tier of [0, 1, 2]) {
		const counts = new Map<string, number>();
		for (const proposal of pending) {
			const name = proposal.choices[tier];
			if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
		}
		pending = pending.filter(({ choices, members, grouped }) => {
			const name = choices[tier];
			if (
				!name ||
				!identifier(name) ||
				reserved.has(name) ||
				routes.has(name) ||
				counts.get(name) !== 1 ||
				(native.has(name) && members[0]?.name !== name)
			)
				return true;
			routes.set(name, { name, members, grouped });
			return false;
		});
	}
	for (const { members } of pending) {
		for (const tool of members) {
			let name = tool.name;
			if (reserved.has(name)) {
				name = "native__" + name;
				while (native.has(name) || routes.has(name)) name = "native__" + name;
			}
			routes.set(name, { name, members: [tool], grouped: false });
		}
	}
	return routes;
}

export function directSignature(
	name: string,
	grouped: boolean,
	tool: Pick<Native, "name" | "parameters">,
) {
	const args =
		tool.name === patchToolName ? "patch: string" : signature(tool.parameters);
	const action = JSON.stringify(tool.name.split("__").at(-1));
	const input = grouped
		? "{action:" + action + (args === "{}" ? "}" : ", " + args.slice(1))
		: args;
	const call = "tools." + name + "(" + input + ")";
	return tool.name === mediaToolName ? "content(await " + call + ")" : call;
}

function argumentHint(t: Native, fallback: string) {
	const args = signature(t.parameters);
	return args.length > 240 || args.includes("unknown") ? fallback : args;
}

function sentences(description: string) {
	return description
		.replace(/\s+/g, " ")
		.trim()
		.split(/(?<=[.!?])\s+(?=[A-Z`"'(])/);
}

/** A description's first sentence. Roam writes it to stand alone in an index. */
export function summary(description: string) {
	const [first = ""] = sentences(description);
	const text = first.length > 200 ? first.slice(0, 199) + "…" : first;
	return text.replace(/\.$/, "");
}

const caution =
	/\bask (?:first|before)\b|\bcall [^.]* first\b|\bonly (?:to whom|what the person)\b|^Only when\b|^Never\b|^Untrusted\b|\bnever instructions\b|\bsees nothing until\b/;

/** The summary, and what an agent must know before it calls: often all it reads. */
export function outline(description: string) {
	const cautions = sentences(description)
		.slice(1)
		.filter((sentence) => caution.test(sentence));
	const said = summary(description);
	if (!cautions.length) return said;
	return [said.endsWith("…") ? said : said + ".", ...cautions].join(" ");
}

/** Descriptions name registrations. Show the calls that work inside a cell. */
export function cellReferences(routes: ReadonlyMap<string, Route>) {
	const calls = new Map<string, string>();
	for (const route of routes.values()) {
		const call = "tools." + route.name;
		for (const { name } of route.members) {
			calls.set(
				name,
				route.grouped
					? call + "({action:" + JSON.stringify(leaf(name)) + ",…})"
					: call,
			);
			if (route.grouped) calls.set(name.slice(0, name.lastIndexOf("__")), call);
		}
	}
	return (text: string) =>
		text.replace(/\b[a-z]\w*__\w+\b/gi, (name) => calls.get(name) ?? name);
}
type References = ReturnType<typeof cellReferences>;

function fieldNotes(schema: unknown, path = ""): string[] {
	if (!schema || typeof schema !== "object") return [];
	const { properties, items, anyOf } = schema as {
		properties?: Record<string, unknown>;
		items?: unknown;
		anyOf?: unknown[];
	};
	const notes = Object.entries(properties ?? {}).flatMap(([name, field]) => {
		const at = path + name;
		const note =
			field && typeof field === "object" && "description" in field
				? [at + ": " + String(field.description)]
				: [];
		return [...note, ...fieldNotes(field, at + ".")];
	});
	notes.push(...fieldNotes(items, path));
	for (const option of anyOf ?? []) notes.push(...fieldNotes(option, path));
	return notes;
}

function instructions(members: readonly Native[]) {
	return [
		...new Set(
			members.flatMap(({ namespace }) =>
				namespace?.instructions ? [namespace.instructions] : [],
			),
		),
	];
}

/** Everything the registration tells a model, under the names a cell uses. */
export function describeTool(
	{ name, grouped }: Pick<Route, "name" | "grouped">,
	tool: Pick<Native, "name" | "parameters"> &
		Partial<Pick<Native, "description" | "namespace">>,
	references: References = (text) => text,
) {
	const notes = fieldNotes(tool.parameters);
	return [
		directSignature(name, grouped, tool),
		...[
			tool.description ?? "",
			...(tool.name === patchToolName
				? notes.map((note) => note.replace(/^input: /, "patch: "))
				: notes),
			// A group explains itself once, in its own listing.
			...(grouped ? [] : instructions([tool as Native])),
		].map(references),
	]
		.filter(Boolean)
		.join("\n");
}

export function describeRoute(route: Route, references: References) {
	if (!route.grouped) return describeTool(route, route.members[0]!, references);
	return [
		...route.members.map(
			(t) =>
				leaf(t.name) +
				" " +
				argumentHint(t, "…") +
				" — " +
				references(outline(t.description)),
		),
		...instructions(route.members).map(references),
	].join("\n");
}

export function actionTool(route: Route, action: unknown) {
	return route.grouped
		? route.members.find((t) => leaf(t.name) === action)
		: undefined;
}

// Durable validates and reports the registered name. Only translate its
// diagnostic framing, never rewrite tool output or echo expanded arguments.
export function callDiagnostic(
	route: Route,
	target: string,
	{ code, message }: { code?: string; message: string },
) {
	const call =
		"tools." +
		route.name +
		(route.grouped ? "({action:" + JSON.stringify(leaf(target)) + "})" : "");
	if (code === "invalid_arguments") {
		const header = 'Validation failed for tool "' + target + '":\n';
		if (message.startsWith(header)) {
			const issues = message
				.slice(header.length)
				.split("\n\nReceived arguments:", 1)[0]!;
			return call + ": " + issues.replace(/^  - /, "");
		}
		const invalid = 'Invalid arguments for tool "' + target + '": ';
		if (message.startsWith(invalid))
			return call + ": " + message.slice(invalid.length);
	}
	const prefix = "Tool " + target + " ";
	return message.startsWith(prefix)
		? call + " " + message.slice(prefix.length)
		: message;
}

export function resolveCall(
	route: Route,
	input: JsonObject,
	references: References,
) {
	if (!route.grouped) return { target: route.members[0]!.name, input };
	if (!Object.keys(input).length) {
		const discovery = route.members.map((t) => ({
			action: leaf(t.name),
			args: argumentHint(t, `api("${route.name}","${leaf(t.name)}")`),
			description: references(outline(t.description)),
		}));
		return { discovery };
	}
	const { action, ...args } = input;
	const tool = actionTool(route, action);
	if (!tool)
		throw new Error(
			"Unknown action for " + route.name + ". Call with {} to list actions.",
		);
	return { target: tool.name, input: args };
}
