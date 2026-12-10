import { describe, test } from "node:test";
import { runIsolated } from "../../scripts/lib/workspace.mjs";

describe("codex-tools", { concurrency: true }, () => {
	for (const mode of ["code", "ts", "vm"]) {
		test(
			`${mode} tree navigation keeps never-enabled tools inactive`,
			{
				timeout: 120_000,
			},
			async () => {
				const expected =
					mode === "ts" ? ["exec", "notebook", "wait"] : ["exec", "wait"];
				await runIsolated(
					process.execPath,
					[
						"test/integration/fixtures/codex-tools.mjs",
						mode,
						JSON.stringify({ expected }),
					],
					{ timeoutMs: 90_000 },
				);
			},
		);
	}

	test(
		"legacy normal settings migrate to vm mode and retain provider scope",
		{
			timeout: 120_000,
		},
		async () => {
			await runIsolated(
				process.execPath,
				[
					"test/integration/fixtures/codex-tools.mjs",
					"normal",
					JSON.stringify({
						config: { scope: { allProviders: "on" } },
						expected: ["exec", "wait"],
						expectedConfig: {
							executionMode: "vm",
							scope: { allProviders: "on" },
							tools: { autoReasoning: false },
						},
					}),
				],
				{ timeoutMs: 90_000 },
			);
		},
	);

	test(
		"tree navigation reapplies the current execution mode instead of the historical loadout",
		{
			timeout: 120_000,
		},
		async () => {
			await runIsolated(
				process.execPath,
				[
					"test/integration/fixtures/codex-tools.mjs",
					"ts",
					JSON.stringify({
						expected: ["exec", "notebook", "wait"],
						selectedPiTools: ["bash", "find", "grep", "ls", "write"],
						switchConfig: { executionMode: "vm" },
						expectedAfter: ["exec", "wait"],
					}),
				],
				{ timeoutMs: 90_000 },
			);
		},
	);

	test(
		"deselecting exec_command survives reload and tree navigation and restores find/grep/ls fallback inside exec",
		{
			timeout: 120_000,
		},
		async () => {
			await runIsolated(
				process.execPath,
				[
					"test/integration/fixtures/codex-tools.mjs",
					"vm",
					JSON.stringify({
						expected: ["exec", "wait"],
						selectedPiTools: [
							"bash",
							"edit",
							"find",
							"grep",
							"ls",
							"read",
							"write",
						],
						deselectNestedTools: ["exec_command"],
						expectedFallbackTools: ["bash", "find", "grep", "ls", "read"],
					}),
				],
				{ timeoutMs: 90_000 },
			);
		},
	);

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
						expectedTools: ["exec", "notebook", "wait"],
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
						expectedTools: ["exec", "notebook", "wait"],
					}),
				],
				{ timeoutMs: 90_000 },
			);
		},
	);
});
