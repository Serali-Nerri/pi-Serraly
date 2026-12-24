// Command parser, catalog formatter, and UTF-8 bounded pagination for progressive skills.

import { Buffer } from "node:buffer";
import { REFERENCE_USAGE } from "./tool-copy.ts";
import type { CatalogSkill, SkillCatalog } from "./discovery.ts";
import type { SkillFiles } from "./skill-files.ts";
import {
	readSkillPackage,
	type SkillRead,
	type SkillReadOutput,
} from "./skill-package.ts";

type SkillRequest =
	| { readonly action: "discover" }
	| { readonly action: "list"; readonly categories: string[] }
	| {
			readonly action: "read";
			readonly name: string;
			readonly selectors: string[];
	  };

interface SkillsRequest {
	readonly commands: SkillRequest[];
	readonly normalized: string;
	readonly offset: number;
}

export const MAX_OUTPUT_BYTES = 48 * 1024;
const MAX_COMMAND_BYTES = 4 * 1024;

function parseCommand(input: string): SkillRequest {
	const parts = input.trim().split(/\s+/).filter(Boolean);
	const [action, ...args] = parts;
	if (!action) return { action: "discover" };
	if (action === "list")
		return { action: "list", categories: [...new Set(args)] };
	if (action === "read" && args.length >= 1) {
		return { action, name: args[0] ?? "", selectors: args.slice(1) };
	}
	if (action === "read") {
		throw new Error(
			'read expects one skill name and optional skill or reference names: "read <exact-skill-name> [skill-or-reference...]"',
		);
	}
	throw new Error(
		'Expected "list [category...]" or "read <exact-skill-name> [skill-or-reference...]". Omit the command to see the catalog and usage.',
	);
}

function formatCommand(commands: readonly SkillRequest[]): string {
	return commands
		.map((group) =>
			group.action === "discover"
				? ""
				: group.action === "list"
					? ["list", ...group.categories].join(" ")
					: ["read", group.name, ...group.selectors].join(" "),
		)
		.join("; ");
}

function parseRequest(input: unknown): SkillsRequest {
	const raw = input === undefined ? "" : input;
	if (typeof raw !== "string")
		throw new Error("skills expects a string command");
	const offsetMatch = raw.match(/(?:^|\s+)--offset\s+(\d+)\s*$/);
	const offset = offsetMatch ? Number(offsetMatch[1]) : 0;
	if (!Number.isSafeInteger(offset))
		throw new Error("--offset expects a non-negative safe integer byte offset");
	const command = offsetMatch ? raw.slice(0, offsetMatch.index) : raw;
	if (/(?:^|\s)--offset(?:\s|$)/.test(command)) {
		throw new Error("Use --offset <byte> once at the end of the command");
	}
	const groups = command.split(";");
	if (groups.length > 1 && groups.some((group) => !group.trim())) {
		throw new Error("Empty command group. Separate read/list commands with ;");
	}
	const commands = groups.map(parseCommand);
	// The original command must fit in the footer. The offset is not part of its budget.
	const normalized = formatCommand(commands);
	if (Buffer.byteLength(normalized) > MAX_COMMAND_BYTES) {
		throw new Error(`skills command exceeds ${MAX_COMMAND_BYTES} bytes`);
	}
	return { commands, normalized, offset };
}

function formatSkillList(
	catalog: readonly CatalogSkill[],
	requestedCategories: readonly string[] = [],
): string {
	const skills = catalog.filter((skill) => !skill.disableModelInvocation);
	const availableCategories = [
		...new Set(skills.flatMap((s) => (s.category ? [s.category] : []))),
	].sort();
	const unknown = requestedCategories.filter(
		(c) => !availableCategories.includes(c),
	);
	if (unknown.length) {
		throw new Error(
			`Unknown categor${unknown.length === 1 ? "y" : "ies"}: ${unknown.join(", ")}. Available: ${
				availableCategories.join(", ") || "none"
			}`,
		);
	}
	const selected = requestedCategories.length
		? skills.filter((s) => requestedCategories.includes(s.category ?? ""))
		: skills;
	if (!selected.length) return "No skills listed.";

	const topLevel = selected.filter((s) => !s.category);
	const groups = new Map<string, CatalogSkill[]>();
	for (const skill of selected) {
		if (!skill.category) continue;
		const group = groups.get(skill.category) ?? [];
		group.push(skill);
		groups.set(skill.category, group);
	}
	const lines = topLevel.map(
		(s) => `- ${s.name}: ${s.description.replace(/\s+/g, " ").trim()}`,
	);
	if (topLevel.length && groups.size) lines.push("");
	for (const [category, categorySkills] of groups) {
		lines.push(`# ${category.replace(/-/g, " ").toUpperCase()}`);
		for (const skill of categorySkills) {
			lines.push(
				`- ${skill.name}: ${skill.description.replace(/\s+/g, " ").trim()}`,
			);
		}
	}
	return lines.join("\n");
}

function boundedOutput(result: SkillReadOutput, request: SkillsRequest) {
	const { output, reads } = result;
	const bytes = Buffer.from(output);
	const { offset } = request;
	if (offset > bytes.length || (offset > 0 && offset === bytes.length)) {
		throw new Error(
			`--offset ${offset} is outside output (${bytes.length} bytes)`,
		);
	}
	if (offset < bytes.length && ((bytes[offset] ?? 0) & 0xc0) === 0x80) {
		throw new Error(`--offset ${offset} splits a UTF-8 character`);
	}
	const page = (text: string, end: number) => ({
		output: text,
		skillReads: {
			version: 1 as const,
			// Only exposed instruction bytes count, never labels, path inventories, or footers.
			reads: reads
				.filter(
					(span) =>
						span.start < span.end && span.start < end && span.end > offset,
				)
				.map<SkillRead>(({ read }) => read),
			continuation: offset > 0,
		},
	});
	if (bytes.length - offset <= MAX_OUTPUT_BYTES) {
		return page(
			offset === 0 ? output : bytes.subarray(offset).toString("utf8"),
			bytes.length,
		);
	}
	const command = request.normalized;
	const footer = (end: number) =>
		`\n\n---\nIncomplete: bytes ${offset}-${end} of ${bytes.length}. Continue:\n${command ? `${command} ` : ""}--offset ${end}`;
	let end = offset + MAX_OUTPUT_BYTES - Buffer.byteLength(footer(bytes.length));
	while (end > offset && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
	return page(bytes.subarray(offset, end).toString("utf8") + footer(end), end);
}

function discoveryText(skills: readonly CatalogSkill[], usage: string): string {
	return `${usage}\nSeparate full commands with semicolons. ${REFERENCE_USAGE}\n\n${formatSkillList(skills)}`;
}

export function catalogPage(
	skills: readonly CatalogSkill[],
	usage: string,
): string {
	return boundedOutput(
		{ output: discoveryText(skills, usage), reads: [] },
		parseRequest(""),
	).output;
}

/** Run a progressive skills command against `files` and return bounded output plus read receipts. */
export async function runSkills(
	input: unknown,
	files: SkillFiles,
	catalog: SkillCatalog,
	usage: string,
) {
	const request = parseRequest(input);
	files.check();
	const result: SkillReadOutput = { output: "", reads: [] };
	for (const [index, command] of request.commands.entries()) {
		files.check();
		if (index) result.output += "\n\n";
		if (command.action === "read") {
			const selected = await readSkillPackage(
				catalog,
				command.name,
				command.selectors,
				files,
			);
			const start = Buffer.byteLength(result.output);
			result.output += selected.output;
			result.reads.push(
				...selected.reads.map((span) => ({
					read: span.read,
					start: start + span.start,
					end: start + span.end,
				})),
			);
		} else {
			result.output +=
				command.action === "discover"
					? discoveryText(catalog.skills, usage)
					: `${REFERENCE_USAGE}\n\n${formatSkillList(catalog.skills, command.categories)}`;
		}
	}
	return boundedOutput(result, request);
}
