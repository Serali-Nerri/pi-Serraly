import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import {
	runAggregateRuntimeAcceptance,
	runRuntimeAcceptance,
} from "./fixtures/runtime.mjs";

const extensionEntries = [
	"node_modules/@howaboua/pi-ask/index.js",
	"node_modules/@howaboua/pi-codex-provider/dist/index.js",
	"node_modules/@howaboua/pi-live-voice/index.js",
	"node_modules/@howaboua/pi-reactions/src/index.js",
	"packages/pi-agent-comms/index.ts",
	"packages/pi-auto-trees/index.ts",
	"packages/pi-better-skills-tool/index.ts",
	"packages/pi-codex-conversion/dist/index.js",
	"packages/pi-codex-imagegen/index.ts",
	"packages/pi-github-watch/index.ts",
	"packages/pi-schedule/index.ts",
	"packages/pi-session-recap/index.ts",
	"packages/pi-shepherdr/index.ts",
	"packages/pi-suggestions/index.ts",
	"packages/pi-ui/dist/index.ts",
].sort();

test(
	"released Pi loads every imported package and completes session cleanup",
	{
		timeout: 120_000,
	},
	async () => {
		const report = await runRuntimeAcceptance();

		assert.deepEqual(report.loadErrors, []);
		assert.deepEqual(report.runtimeErrors, []);
		assert.equal(report.extensionCount, extensionEntries.length);
		assert.deepEqual(
			report.extensions.map((extension) => extension.path),
			extensionEntries,
		);
		assert.deepEqual(report.packageDirectories, [
			"node_modules/@howaboua/pi-ask",
			"node_modules/@howaboua/pi-codex-provider",
			"node_modules/@howaboua/pi-live-voice",
			"node_modules/@howaboua/pi-reactions",
			"packages/pi-agent-comms",
			"packages/pi-auto-trees",
			"packages/pi-better-skills-tool",
			"packages/pi-codex-conversion",
			"packages/pi-codex-imagegen",
			"packages/pi-github-watch",
			"packages/pi-pstack",
			"packages/pi-schedule",
			"packages/pi-session-recap",
			"packages/pi-shepherdr",
			"packages/pi-suggestions",
			"packages/pi-ui",
		]);
		assert.deepEqual(
			[
				...new Set(report.extensions.map((extension) => extension.package)),
			].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
			[
				"@howaboua/pi-ask",
				"@howaboua/pi-codex-provider",
				"@howaboua/pi-live-voice",
				"@howaboua/pi-reactions",
				"@thelya/pi-agent-comms",
				"@thelya/pi-auto-trees",
				"@thelya/pi-better-skills-tool",
				"@thelya/pi-codex-conversion",
				"@thelya/pi-codex-imagegen",
				"@thelya/pi-github-watch",
				"@thelya/pi-schedule",
				"@thelya/pi-session-recap",
				"@thelya/pi-shepherdr",
				"@thelya/pi-suggestions",
				"@thelya/pi-ui",
			],
		);
		const pstackSkills = report.skills.filter((skill) =>
			skill.path.startsWith("packages/pi-pstack/"),
		);
		assert.deepEqual(report.skillDiagnostics, []);
		assert.equal(pstackSkills.length, 61);
		assert.ok(
			pstackSkills.some(
				(skill) => skill.name === "poteto-mode" && skill.explicitOnly,
			),
		);
		assert.equal(
			pstackSkills.find((skill) => skill.name === "no-prose")?.explicitOnly,
			true,
			"no-prose must load as an explicit-only skill",
		);
		assert.deepEqual(
			pstackSkills
				.filter((skill) => !skill.explicitOnly)
				.map((skill) => skill.name)
				.sort(),
			["control-cli", "control-ui", "deslop"],
		);

		assert.deepEqual(report.tools, [
			"agents",
			"apply_patch",
			"ask",
			"board",
			"change_reasoning",
			"exec",
			"exec_command",
			"get_context_remaining",
			"github_watch",
			"history",
			"imagegen",
			"models",
			"new_context",
			"notebook",
			"notes",
			"read_audio",
			"schedule",
			"skills",
			"view_image",
			"wait",
			"write_stdin",
		]);
		assert.deepEqual(report.commands, [
			"board",
			"end",
			"herdr",
			"imagegen",
			"live-voice",
			"marker",
			"notes",
			"openai-codex",
			"pcc",
			"persistent",
			"prime",
			"recap",
			"rename",
			"roles",
			"schedule",
			"skill-mode",
			"suggestions",
			"tasks",
			"ui",
		]);
		assert.deepEqual(report.prompts, ["fold", "grill"]);

		for (const name of ["autoTrees", "ask"]) {
			assert.equal(
				report.config[name].readError,
				undefined,
				`${name} seed file should be readable`,
			);
			assert.equal(typeof report.config[name], "object");
		}
		assert.deepEqual(report.profiles, ["explorer", "general", "reviewer"]);
		assert.equal(report.profileMarker, true);
		assert.equal(report.viewer.protocol, "pi-board-viewer/1");
		assert.equal(report.viewer.startServer, "function");
		assert.equal(report.viewer.indexReferencesAssets, true);
		assert.ok(report.viewer.assets["web/index.html"] > 0);
		assert.ok(report.viewer.assets["web/app.js"] > 0);
		assert.ok(report.viewer.assets["web/style.css"] > 0);

		assert.equal(report.authFileExists, true);
		assert.deepEqual(report.authFile, {});
		assert.ok(
			report.modelFallbackMessage,
			"fixture should start without a configured model",
		);
		assert.deepEqual(report.projectEntries, []);

		assert.equal(report.execution.execCommand.isError, false);
		assert.equal(report.execution.execCommand.exitCode, 0);
		assert.match(report.execution.execCommand.output, /runtime-probe-ok/);
		assert.equal(report.execution.execCommand.sessionId, null);
		assert.equal(report.execution.applyPatch.isError, false);
		assert.equal(report.execution.applyPatch.status, "success");
		assert.ok(
			report.execution.applyPatch.createdFiles.some((path) =>
				path.endsWith("runtime-probe.txt"),
			),
			"apply_patch should report the created fixture file",
		);
		assert.equal(report.execution.applyPatch.fileText, "runtime-probe-ok\n");
		assert.ok(report.resources.bashWasm.bytes > 0);
		assert.equal(report.resources.bashWasm.valid, true);
		assert.ok(report.resources.codexTokenizer.tokenCount > 0);
		assert.equal(report.resources.codexTokenizer.text, "runtime-probe-ok");
		assert.deepEqual(report.resources.voiceHostSettings, {
			entry: "node_modules/@howaboua/pi-live-voice/dist/host-settings.js",
			configFile: "pi-live-voice.json",
			scope: "Global",
		});
		assert.ok(
			report.optionalIntegrations.codeMode.deferredEmptyCalls.includes(
				"schedule",
			),
			"schedule should support no-argument discovery while deferred",
		);
		assert.equal(report.optionalIntegrations.codeMode.providers, 8);
		assert.deepEqual(report.optionalIntegrations.codeMode.allToolNames, [
			"agents",
			"ask",
			"board",
			"github_watch",
			"history",
			"imagegen",
			"new_context",
			"notes",
			"schedule",
			"skills",
		]);
		assert.deepEqual(report.optionalIntegrations.codeMode.activeToolNames, [
			"agents",
			"ask",
			"github_watch",
			"imagegen",
			"schedule",
			"skills",
		]);
		assert.equal(report.shutdownCleanup.codeModeProviders, 0);
		assert.equal(report.runtimeDisposed, true);
		assert.equal(report.workspaceRemoved, true);
	},
);

test(
	"released Pi loads the @thelya/pi-extensions aggregate without duplicate registrations",
	{ timeout: 120_000 },
	async () => {
		const aggregateEntries = [
			"packages/pi-extensions/extensions/pi-agent-comms.ts",
			"packages/pi-extensions/extensions/pi-ask.ts",
			"packages/pi-extensions/extensions/pi-auto-trees.ts",
			"packages/pi-extensions/extensions/pi-better-skills-tool.ts",
			"packages/pi-extensions/extensions/pi-codex-conversion.ts",
			"packages/pi-extensions/extensions/pi-codex-imagegen.ts",
			"packages/pi-extensions/extensions/pi-codex-provider.ts",
			"packages/pi-extensions/extensions/pi-github-watch.ts",
			"packages/pi-extensions/extensions/pi-live-voice.ts",
			"packages/pi-extensions/extensions/pi-reactions.ts",
			"packages/pi-extensions/extensions/pi-schedule.ts",
			"packages/pi-extensions/extensions/pi-session-recap.ts",
			"packages/pi-extensions/extensions/pi-shepherdr.ts",
			"packages/pi-extensions/extensions/pi-suggestions.ts",
			"packages/pi-extensions/extensions/pi-ui.ts",
		];
		const report = await runAggregateRuntimeAcceptance();

		assert.deepEqual(report.loadErrors, []);
		assert.deepEqual(report.runtimeErrors, []);
		assert.deepEqual(
			report.extensions.map((entry) => entry.path),
			aggregateEntries,
		);
		assert.ok(
			report.extensions.every(
				(entry) => entry.package === "@thelya/pi-extensions",
			),
		);
		assert.equal(new Set(report.rawCommands).size, report.rawCommands.length);
		for (const tool of [
			"apply_patch",
			"ask",
			"github_watch",
			"imagegen",
			"notes",
			"schedule",
			"skills",
		]) {
			assert.ok(report.tools.includes(tool), "missing tool " + tool);
		}
		for (const command of [
			"board",
			"openai-codex",
			"live-voice",
			"marker",
			"recap",
			"skill-mode",
			"suggestions",
			"ui",
		]) {
			assert.ok(
				report.commands.includes(command),
				"missing command " + command,
			);
		}
		assert.ok(report.optionalIntegrations.codeMode.providers > 0);
		for (const name of ["ask", "github_watch", "schedule", "skills"]) {
			assert.ok(
				report.optionalIntegrations.codeMode.activeToolNames.includes(name),
			);
		}
		assert.equal(report.shutdownCleanup.codeModeProviders, 0);
		assert.equal(report.runtimeDisposed, true);
		assert.equal(report.workspaceRemoved, true);
	},
);

test("Node loads better-sqlite3 from pi-agent-comms", () => {
	const require = createRequire(
		new URL("../../packages/pi-agent-comms/package.json", import.meta.url),
	);
	const Database = require("better-sqlite3");
	const db = new Database(":memory:");
	try {
		const { sqlite } = db.prepare("SELECT sqlite_version() AS sqlite").get();
		assert.match(sqlite, /^\d+\.\d+\.\d+/);
	} finally {
		db.close();
	}
});
