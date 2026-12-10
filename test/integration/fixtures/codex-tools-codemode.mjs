import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	createAssistantMessageEventStream,
	getCurrentTools,
} from "@earendil-works/pi-ai";
import {
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
	createCodemodeExtension,
	createEventBus,
	createMcpExtension,
	createToolSearchExtension,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { root } from "../../../scripts/lib/workspace.mjs";
import { model } from "./codex-tools-extension.mjs";

const options = JSON.parse(process.argv[2] ?? "{}");
const defaultTools = options.defaultTools ?? ["read", "bash", "edit", "write"];
const codemodeSetting = options.codemodeSetting;
const withMcpServer = options.withMcpServer ?? false;
const expectedTools = options.expectedTools ?? ["exec", "notebook", "wait"];
const cwd = join(process.env.HOME, "work");
const agentDir = process.env.PI_CODING_AGENT_DIR;
await mkdir(cwd, { recursive: true });
await writeFile(
	join(agentDir, "pi-codex-conversion.json"),
	JSON.stringify({
		executionMode: "ts",
		scope: { mode: "all", modelOverrides: {} },
		tools: { autoReasoning: false },
	}),
);

globalThis.fetch = async () => {
	throw new DOMException("Offline codemode integration fixture", "AbortError");
};

const captured = [];
const errors = [];

function createObserverExtension() {
	return (pi) => {
		const registerProvider = () =>
			pi.registerProvider("synthetic-local", {
				api: "openai-codex-responses",
				apiKey: "synthetic-test-key",
				baseUrl: "https://synthetic.invalid",
				models: [model],
				streamSimple(currentModel, context) {
					const declaredTools = getCurrentTools(context.messages)
						.map((tool) => tool.name)
						.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
					const sections = {};
					for (const message of context.messages) {
						if (message.role !== "system" || !message.sections) continue;
						for (const [key, value] of Object.entries(message.sections)) {
							if (value === null) delete sections[key];
							else sections[key] = value;
						}
					}
					captured.push({ declaredTools, sections });
					const stream = createAssistantMessageEventStream();
					const message = {
						role: "assistant",
						api: currentModel.api,
						provider: currentModel.provider,
						model: currentModel.id,
						content: [{ type: "text", text: "Synthetic response" }],
						stopReason: "stop",
						timestamp: Date.now(),
						usage: {
							input: 1,
							output: 1,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 2,
							cost: {
								input: 0,
								output: 0,
								cacheRead: 0,
								cacheWrite: 0,
								total: 0,
							},
						},
					};
					stream.push({ type: "start", partial: message });
					stream.push({ type: "done", reason: "stop", message });
					stream.end();
					return stream;
				},
			});
		registerProvider();
		pi.on("session_start", registerProvider);
	};
}

function createFakeMcpToolExtension() {
	return (pi) => {
		pi.registerTool({
			name: "mcp__docs__search",
			label: "docs/search",
			description: "Search docs",
			parameters: { type: "object", properties: { q: { type: "string" } } },
			exposure: "codemode",
			namespace: {
				name: "mcp__docs",
				aliases: ["docs"],
				description: "Docs MCP server",
			},
			async execute() {
				return { content: [{ type: "text", text: "ok" }] };
			},
		});
	};
}

const eventBus = createEventBus();
const sessionManager = SessionManager.inMemory(cwd);
const modelRuntime = await ModelRuntime.create({
	authPath: join(agentDir, "auth.json"),
	modelsPath: null,
	allowModelNetwork: false,
	refreshOnCreate: false,
});
const settingsManager = SettingsManager.inMemory({
	defaultTools,
	...(codemodeSetting ? { codemode: codemodeSetting } : {}),
});

let runtime;
try {
	runtime = await createAgentSessionRuntime(
		async (runtimeOptions) => {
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
						"builtin:codemode",
						"builtin:tool-search",
						"builtin:mcp",
					],
					extensionFactories: [
						createObserverExtension(),
						...(withMcpServer ? [createFakeMcpToolExtension()] : []),
						{
							name: "codemode",
							factory: createCodemodeExtension(),
							replaceable: true,
							builtin: true,
						},
						{
							name: "tool-search",
							factory: createToolSearchExtension(),
							replaceable: true,
							builtin: true,
						},
						{
							name: "mcp",
							factory: createMcpExtension({
								loadConfig: () => ({
									servers: withMcpServer
										? [
												{
													name: "docs",
													source: "mcp.json",
													scope: "global",
													config: {
														url: "https://example.invalid/mcp",
														description: "Docs server",
														enabled: true,
													},
												},
											]
										: [],
									errors: [],
									autoEnableCodemode: true,
								}),
								createTransport: () => {
									throw new Error("Offline MCP fixture");
								},
							}),
							replaceable: true,
							builtin: true,
						},
					],
				},
			});
			const created = await createAgentSessionFromServices({
				services,
				sessionManager: runtimeOptions.sessionManager,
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
	await session.prompt("Synthetic codemode prompt check");

	assert.equal(captured.length, 1);
	const request = captured[0];
	assert.deepEqual(request.declaredTools, expectedTools);
	assert.equal(
		Object.hasOwn(request.sections, "codemode"),
		false,
		"system prompt must not include built-in codemode section while PCC exec is active",
	);
	if (withMcpServer) {
		assert.equal(
			typeof request.sections.mcp_servers,
			"string",
			"built-in MCP must retain mcp_servers section when PCC suppresses codemode",
		);
		assert.ok(
			request.sections.mcp_servers.includes("tools.mcp__docs()"),
			`expected PCC-projected MCP server binding, got: ${request.sections.mcp_servers}`,
		);
	}
	assert.deepEqual(errors, []);
} finally {
	await runtime?.dispose();
}
