import { describe, test } from "node:test";
import { runIsolated } from "../../scripts/lib/workspace.mjs";

describe("codex-tools", { concurrency: true }, () => {
	const selectedPiTools = [
		"bash",
		"edit",
		"find",
		"grep",
		"ls",
		"read",
		"write",
	];
	const scenarios = [
		["tree navigation keeps never-enabled tools inactive", {}],
		[
			"legacy settings drop obsolete mode selection but retain provider scope",
			{
				config: { executionMode: "normal", scope: { allProviders: "on" } },
				expectedConfig: {
					scope: { allProviders: "on" },
					tools: { autoReasoning: false },
				},
			},
		],
		[
			"tree navigation keeps exec and wait after disabling PCC Notebook",
			{
				selectedPiTools: ["bash", "find", "grep", "ls", "write"],
				switchConfig: { notebook: { enabled: false } },
			},
		],
		[
			"deselecting exec_command restores only the selected read and shell tools after reload and tree navigation",
			{
				selectedPiTools,
				deselectNestedTools: ["exec_command"],
				expectedFallbackTools: ["bash", "find", "grep", "ls", "read"],
			},
		],
		[
			"deselecting apply_patch independently restores selected edit tools",
			{
				selectedPiTools,
				deselectNestedTools: ["apply_patch"],
				expectedFallbackTools: ["edit", "write"],
			},
		],
		[
			"reload and tree navigation do not re-enable deselected media or unselected Pi tools",
			{
				selectedPiTools: ["find", "write"],
				deselectNestedTools: ["apply_patch", "exec_command", "view_media"],
				expectedFallbackTools: ["find", "write"],
			},
		],
	];
	for (const [title, options] of scenarios) {
		test(title, { timeout: 120_000 }, async () => {
			await runIsolated(
				process.execPath,
				["test/integration/fixtures/codex-tools.mjs", JSON.stringify(options)],
				{ timeoutMs: 90_000 },
			);
		});
	}

	test(
		"built-in codemode stays out of system prompt and MCP servers remain PCC-projected under codemode mode on",
		{
			timeout: 120_000,
		},
		async () => {
			await runIsolated(
				process.execPath,
				[
					"test/integration/fixtures/codex-tools-codemode.mjs",
					JSON.stringify({
						codemodeSetting: { mode: "on", inlineBudget: 0 },
						withMcpServer: true,
					}),
				],
				{ timeoutMs: 90_000 },
			);
		},
	);

	test(
		"built-in codemode stays out of system prompt under codemode mode only",
		{
			timeout: 120_000,
		},
		async () => {
			await runIsolated(
				process.execPath,
				[
					"test/integration/fixtures/codex-tools-codemode.mjs",
					JSON.stringify({
						defaultTools: ["read", "bash", "edit", "write", "codemode"],
						codemodeSetting: { mode: "only", inlineBudget: 0 },
						withMcpServer: false,
					}),
				],
				{ timeoutMs: 90_000 },
			);
		},
	);
});
