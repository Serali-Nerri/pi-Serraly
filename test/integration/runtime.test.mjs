import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import {
	runAggregateRuntimeAcceptance,
	runRuntimeAcceptance,
} from "./fixtures/runtime.mjs";

const expectedTools = [
	"agents",
	"apply_patch",
	"ask",
	"attach_media",
	"audiogen",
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
	"notes",
	"schedule",
	"skills",
	"view_media",
	"wait",
	"write_stdin",
];
const expectedCommands = [
	"board",
	"end",
	"google-usage",
	"herdr",
	"imagegen",
	"live-voice",
	"marker",
	"mode",
	"notebook",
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
	"swarm",
	"tasks",
	"ui",
];

const extensionEntries = [
	"node_modules/@howaboua/pi-ask/index.js",
	"node_modules/@howaboua/pi-codex-audiogen/index.js",
	"node_modules/@howaboua/pi-codex-imagegen/index.js",
	"node_modules/@howaboua/pi-codex-provider/dist/index.js",
	"node_modules/@howaboua/pi-google-interactions-provider-beta/dist/index.js",
	"node_modules/@howaboua/pi-live-voice/index.js",
	"node_modules/@howaboua/pi-reactions/src/index.js",
	"node_modules/@howaboua/pi-subdir-agents/index.js",
	"node_modules/@howaboua/pi-suggestions/index.js",
	"pi/extensions/agent-comms/index.ts",
	"pi/extensions/auto-trees/index.ts",
	"pi/extensions/better-skills-tool/index.ts",
	"pi/extensions/codex-conversion/dist/index.js",
	"pi/extensions/github-watch/index.ts",
	"pi/extensions/schedule/index.ts",
	"pi/extensions/session-recap/index.ts",
	"pi/extensions/shepherdr/index.ts",
	"pi/extensions/ui/dist/index.ts",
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
		assert.equal(
			report.lastExtension,
			"node_modules/@howaboua/pi-suggestions/index.js",
		);
		assert.deepEqual(report.packageDirectories, [
			"node_modules/@howaboua/pi-ask",
			"node_modules/@howaboua/pi-codex-audiogen",
			"node_modules/@howaboua/pi-codex-imagegen",
			"node_modules/@howaboua/pi-codex-provider",
			"node_modules/@howaboua/pi-google-interactions-provider-beta",
			"node_modules/@howaboua/pi-live-voice",
			"node_modules/@howaboua/pi-reactions",
			"node_modules/@howaboua/pi-subdir-agents",
			"node_modules/@howaboua/pi-suggestions",
			"pi/extensions/agent-comms",
			"pi/extensions/auto-trees",
			"pi/extensions/better-skills-tool",
			"pi/extensions/codex-conversion",
			"pi/extensions/github-watch",
			"pi/extensions/schedule",
			"pi/extensions/session-recap",
			"pi/extensions/shepherdr",
			"pi/extensions/ui",
			"skills/pstack",
		]);
		assert.deepEqual(
			[
				...new Set(report.extensions.map((extension) => extension.package)),
			].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
			[
				"@howaboua/pi-ask",
				"@howaboua/pi-codex-audiogen",
				"@howaboua/pi-codex-imagegen",
				"@howaboua/pi-codex-provider",
				"@howaboua/pi-google-interactions-provider-beta",
				"@howaboua/pi-live-voice",
				"@howaboua/pi-reactions",
				"@howaboua/pi-subdir-agents",
				"@howaboua/pi-suggestions",
				"@thelya/pi-agent-comms",
				"@thelya/pi-auto-trees",
				"@thelya/pi-better-skills-tool",
				"@thelya/pi-codex-conversion",
				"@thelya/pi-github-watch",
				"@thelya/pi-schedule",
				"@thelya/pi-session-recap",
				"@thelya/pi-shepherdr",
				"@thelya/pi-ui",
			],
		);
		const pstackSkills = report.skills.filter((skill) =>
			skill.path.startsWith("skills/pstack/"),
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

		assert.deepEqual(report.tools, expectedTools);
		assert.deepEqual(report.commands, expectedCommands);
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
		for (const name of ["audiogen", "schedule"]) {
			assert.ok(
				report.optionalIntegrations.codeMode.deferredEmptyCalls.includes(name),
				name + " should support no-argument discovery while deferred",
			);
		}
		assert.equal(report.optionalIntegrations.codeMode.providers, 10);
		assert.deepEqual(report.optionalIntegrations.codeMode.allToolNames, [
			"agents",
			"ask",
			"attach_media",
			"audiogen",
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
			"audiogen",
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
			"pi/bundles/extensions/extensions/pi-agent-comms.ts",
			"pi/bundles/extensions/extensions/pi-ask.ts",
			"pi/bundles/extensions/extensions/pi-auto-trees.ts",
			"pi/bundles/extensions/extensions/pi-better-skills-tool.ts",
			"pi/bundles/extensions/extensions/pi-codex-audiogen.ts",
			"pi/bundles/extensions/extensions/pi-codex-conversion.ts",
			"pi/bundles/extensions/extensions/pi-codex-imagegen.ts",
			"pi/bundles/extensions/extensions/pi-codex-provider.ts",
			"pi/bundles/extensions/extensions/pi-github-watch.ts",
			"pi/bundles/extensions/extensions/pi-google-interactions-provider-beta.ts",
			"pi/bundles/extensions/extensions/pi-live-voice.ts",
			"pi/bundles/extensions/extensions/pi-reactions.ts",
			"pi/bundles/extensions/extensions/pi-schedule.ts",
			"pi/bundles/extensions/extensions/pi-session-recap.ts",
			"pi/bundles/extensions/extensions/pi-shepherdr.ts",
			"pi/bundles/extensions/extensions/pi-subdir-agents.ts",
			"pi/bundles/extensions/extensions/pi-suggestions.ts",
			"pi/bundles/extensions/extensions/pi-ui.ts",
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
		assert.equal(
			report.lastExtension,
			"pi/bundles/extensions/extensions/pi-suggestions.ts",
		);
		assert.deepEqual(report.tools, expectedTools);
		assert.deepEqual(report.commands, expectedCommands);
		assert.ok(report.optionalIntegrations.codeMode.providers > 0);
		for (const name of [
			"ask",
			"audiogen",
			"github_watch",
			"schedule",
			"skills",
		]) {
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
		new URL("../../pi/extensions/agent-comms/package.json", import.meta.url),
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
