import assert from "node:assert/strict";
import test from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createSyntheticSourceInfo } from "@earendil-works/pi-coding-agent";
import {
	prepareCodexSystemPrompt,
	type PiSystemPromptOptions,
} from "../src/prompt/build-system-prompt.ts";
import { projectCodeModeMcpSections } from "../src/prompt/mcp-server-section.ts";

function makeOptions(
	overrides: Partial<PiSystemPromptOptions> = {},
): PiSystemPromptOptions {
	return {
		cwd: "/tmp/work",
		selectedTools: ["read", "bash", "edit", "write"],
		hiddenTools: [],
		toolSnippets: {},
		toolGuidelines: {},
		promptGuidelines: [],
		appendSystemPrompt: "",
		sections: {},
		contextFiles: [],
		skills: [],
		...overrides,
	};
}

test("prepareCodexSystemPrompt hides sections.codemode while exec is active and restores it when inactive", () => {
	const options = makeOptions({
		selectedTools: ["exec", "wait", "notebook", "codemode"],
	});

	prepareCodexSystemPrompt(options, { executionMode: "ts" });
	options.sections["codemode"] = "declare const tools: {};";

	assert.equal(options.sections["codemode"], undefined);
	assert.equal({ ...options.sections }["codemode"], undefined);

	options.selectedTools = ["read", "codemode"];
	assert.equal(options.sections["codemode"], "declare const tools: {};");
	assert.equal({ ...options.sections }["codemode"], "declare const tools: {};");
});

test("prepareCodexSystemPrompt preserves preexisting codemode section as fallback", () => {
	const options = makeOptions({
		selectedTools: ["exec", "wait", "codemode"],
		sections: { codemode: "preexisting codemode section" },
	});

	prepareCodexSystemPrompt(options, { executionMode: "vm" });
	assert.equal(options.sections["codemode"], undefined);

	options.selectedTools = ["codemode"];
	assert.equal(options.sections["codemode"], "preexisting codemode section");
});

test("prepareCodexSystemPrompt honors isExecActive before selectedTools sync and respects explicit selectedTools edits", () => {
	let active = true;
	const options = makeOptions({
		selectedTools: ["read", "codemode"],
	});

	prepareCodexSystemPrompt(options, {
		executionMode: "ts",
		isExecActive: () => active,
	});
	options.sections["codemode"] = "late codemode section";

	assert.equal(options.sections["codemode"], undefined);

	active = false;
	assert.equal(options.sections["codemode"], "late codemode section");

	active = true;
	assert.equal(options.sections["codemode"], undefined);

	options.selectedTools = ["read", "bash", "codemode"];
	assert.equal(options.sections["codemode"], "late codemode section");
});

test("a dynamic skills section takes precedence over the final reader's fallback", () => {
	const filePath = "/tmp/alpha/SKILL.md";
	const options = makeOptions({
		selectedTools: ["skills"],
		skills: [
			{
				name: "alpha",
				description: "Fixture alpha",
				filePath,
				baseDir: "/tmp/alpha",
				sourceInfo: createSyntheticSourceInfo(filePath, { source: "test" }),
				disableModelInvocation: false,
			},
		],
	});
	Object.defineProperty(options.sections, "skills", {
		configurable: true,
		enumerable: true,
		get: () =>
			options.selectedTools.includes("skills") ? "Tool catalog" : undefined,
	});
	prepareCodexSystemPrompt(options, {
		executionMode: "vm",
		heavySystemPromptOverwrite: true,
	});

	for (const tools of [["read"], ["exec", "wait"]]) {
		options.selectedTools = tools;
		assert.match(options.sections["skills"] ?? "", /alpha: Fixture alpha/);
	}
	options.selectedTools = ["skills"];
	assert.equal(options.sections["skills"], "Tool catalog");
	options.sections["skills"] = "Later catalog";
	assert.equal(options.sections["skills"], "Later catalog");
});

test("prepareCodexSystemPrompt strips codemode block under forceSystemPrompt", () => {
	const options = makeOptions({
		selectedTools: ["exec", "wait", "notebook"],
		forceSystemPrompt:
			"Base instructions\n\n<codemode>\nleaked catalog\n</codemode>\n\nTrailing guidance",
	});

	prepareCodexSystemPrompt(options, { executionMode: "ts" });

	assert.ok(options.forceSystemPrompt);
	assert.equal(options.forceSystemPrompt.includes("<codemode>"), false);
	assert.equal(options.forceSystemPrompt.includes("leaked catalog"), false);
});

test("a complete prompt override without a catalog stays free of skill listings", () => {
	const options = makeOptions({
		selectedTools: ["exec", "wait"],
		forceSystemPrompt: "Only the supplied instructions.",
		sections: { skills: "Structured catalog" },
	});
	prepareCodexSystemPrompt(options, { executionMode: "vm" });
	assert.doesNotMatch(
		options.forceSystemPrompt ?? "",
		/<skills>|Structured catalog/,
	);
});

test("projectCodeModeMcpSections rewrites Pi 1.9.0 api() and Pi 1.8.0 searchTools() omission lines", () => {
	const makeMessage = (omissionLine: string): AgentMessage => ({
		role: "system",
		content: "",
		timestamp: 0,
		sections: {
			mcp_servers: [
				"<mcp_servers>",
				"MCP servers whose tools are not declared to you. Call the tools of `codemode` servers from codemode scripts.",
				"- mcp__docs (codemode): Docs server",
				omissionLine,
				"</mcp_servers>",
			].join("\n"),
		},
	});

	const pi19 = projectCodeModeMcpSections(
		[makeMessage("- … 2 more servers; find their tools with api()")],
		(namespace) => namespace,
	);
	const pi19Section =
		pi19[0]?.role === "system" ? pi19[0].sections?.["mcp_servers"] : undefined;
	assert.equal(
		pi19Section,
		[
			"<mcp_servers>",
			"MCP servers in exec. Call a server without arguments to list its tools.",
			"- tools.mcp__docs(): Docs server",
			"- … 2 more servers; list with ALL_TOOLS",
			"</mcp_servers>",
		].join("\n"),
	);

	const pi18 = projectCodeModeMcpSections(
		[makeMessage("- … 1 more server; find their tools with searchTools()")],
		(namespace) => namespace,
	);
	const pi18Section =
		pi18[0]?.role === "system" ? pi18[0].sections?.["mcp_servers"] : undefined;
	assert.equal(
		pi18Section,
		[
			"<mcp_servers>",
			"MCP servers in exec. Call a server without arguments to list its tools.",
			"- tools.mcp__docs(): Docs server",
			"- … 1 more server; list with ALL_TOOLS",
			"</mcp_servers>",
		].join("\n"),
	);
});
