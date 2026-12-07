import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
	createEventBus,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { root } from "../../../scripts/lib/workspace.mjs";
import { model } from "./codex-tools-extension.mjs";

const nestedAdapterTools = [
	"apply_patch",
	"change_reasoning",
	"exec_command",
	"models",
	"view_image",
	"write_stdin",
];
const mode = process.argv[2];
const options = JSON.parse(process.argv[3] ?? "{}");
const expected = options.expected ?? ["exec", "wait"];
const selectedPiTools = options.selectedPiTools ?? [
	"read",
	"bash",
	"edit",
	"write",
];
const deselectNestedTools = options.deselectNestedTools ?? [];
const expectedFallbackTools = options.expectedFallbackTools ?? [];
const expectedToolkitTools = ["models", ...expectedFallbackTools].sort((a, b) =>
	a < b ? -1 : a > b ? 1 : 0,
);
// Pi keeps nested adapter tools and selected Pi tools admitted; PCC hides their declarations from model requests.
const expectedActive = [
	...expected,
	...nestedAdapterTools,
	...selectedPiTools,
].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const expectedAfter = options.expectedAfter ?? expected;
const expectedActiveAfter = [
	...expectedAfter,
	...nestedAdapterTools.filter((name) => !deselectNestedTools.includes(name)),
	...selectedPiTools,
].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const cwd = join(process.env.HOME, "work");
const agentDir = process.env.PI_CODING_AGENT_DIR;
await mkdir(cwd, { recursive: true });
const configPath = join(agentDir, "pi-codex-conversion.json");
let config = JSON.stringify({
	executionMode: mode,
	scope: { mode: "all", modelOverrides: {} },
	tools: { autoReasoning: false },
	...options.config,
});
await writeFile(configPath, config);

// The official Code host is not needed for declaration/lifecycle acceptance.
// Abort optional prewarming before it can download an executable; the process
// network guard still rejects any other outbound operation.
globalThis.fetch = async () => {
	throw new DOMException("Offline tool declaration fixture", "AbortError");
};

const eventBus = createEventBus();
const requests = [];
eventBus.on("fixture:model-request", (tools) => requests.push(tools.sort()));
const errors = [];
const sessionManager = SessionManager.inMemory(cwd);
const modelRuntime = await ModelRuntime.create({
	authPath: join(agentDir, "auth.json"),
	modelsPath: null,
	allowModelNetwork: false,
	refreshOnCreate: false,
});
const settingsManager = SettingsManager.inMemory({
	defaultTools: selectedPiTools,
});
const latestToolkitTools = () => {
	const updates = sessionManager
		.getBranch()
		.filter(
			(entry) =>
				entry.type === "custom" && entry.customType === "codex-toolkit-update",
		);
	return (updates.at(-1)?.data?.tools ?? []).map((tool) => tool.name).sort();
};
let runtime;
try {
	runtime = await createAgentSessionRuntime(
		async (options) => {
			const services = await createAgentSessionServices({
				cwd,
				agentDir,
				modelRuntime,
				settingsManager,
				resourceLoaderOptions: {
					eventBus,
					noExtensions: true,
					noSkills: true,
					noPromptTemplates: true,
					noThemes: true,
					noContextFiles: true,
					additionalExtensionPaths: [
						join(root, "packages/pi-codex-conversion"),
						join(root, "test/integration/fixtures/codex-tools-extension.mjs"),
					],
				},
			});
			const created = await createAgentSessionFromServices({
				services,
				sessionManager: options.sessionManager,
				thinkingLevel: "high",
			});
			return { ...created, services, diagnostics: services.diagnostics };
		},
		{ cwd, agentDir, sessionManager },
	);
	const session = runtime.session;
	assert.deepEqual(session.resourceLoader.getExtensions().errors, []);
	await session.bindExtensions({ onError: (error) => errors.push(error) });
	await session.setModel(model);
	await session.prompt("First synthetic point");
	// While exec_command and apply_patch are callable, replaced Pi tools (including find/grep/ls) stay hidden from nested tools.
	assert.deepEqual(latestToolkitTools(), ["models"]);
	const firstTarget = sessionManager
		.getBranch()
		.find(
			(entry) => entry.type === "message" && entry.message.role === "assistant",
		).id;
	if (deselectNestedTools.length > 0) {
		session.setActiveToolsByName(
			session
				.getActiveToolNames()
				.filter((name) => !deselectNestedTools.includes(name)),
		);
	}
	await session.prompt("Second synthetic point");
	assert.deepEqual(requests.at(-1), expected);
	assert.deepEqual(
		session.getActiveToolNames().sort(),
		deselectNestedTools.length > 0 ? expectedActiveAfter : expectedActive,
	);
	assert.deepEqual(latestToolkitTools(), expectedToolkitTools);
	const secondTarget = sessionManager
		.getBranch()
		.findLast(
			(entry) => entry.type === "message" && entry.message.role === "assistant",
		).id;
	if (options.switchConfig) {
		config = JSON.stringify({ ...JSON.parse(config), ...options.switchConfig });
		await writeFile(configPath, config);
		await session.reload();
		await session.setModel(model);
		assert.deepEqual(session.getActiveToolNames().sort(), expectedActiveAfter);
	} else if (deselectNestedTools.length > 0) {
		await session.reload();
		await session.setModel(model);
		assert.deepEqual(session.getActiveToolNames().sort(), expectedActiveAfter);
	}
	await session.navigateTree(
		deselectNestedTools.length > 0 ? secondTarget : firstTarget,
		{ summarize: false },
	);
	await session.prompt("Continue after loadout synchronization");
	assert.deepEqual(session.getActiveToolNames().sort(), expectedActiveAfter);
	assert.deepEqual(requests.at(-1), expectedAfter);
	assert.deepEqual(latestToolkitTools(), expectedToolkitTools);
	assert.equal(requests.length, 3);
	assert.deepEqual(errors, []);
	assert.deepEqual(
		JSON.parse(await readFile(configPath, "utf8")),
		options.expectedConfig ?? JSON.parse(config),
	);
} finally {
	await runtime?.dispose();
}
