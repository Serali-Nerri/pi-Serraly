import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	createAgentSessionRuntime,
	createAgentSessionServices,
	createAgentSessionFromServices,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
	fauxProvider,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
const temp = mkdtempSync(
	join(process.platform === "win32" ? tmpdir() : "/tmp", "nb-"),
);
process.env.TMPDIR = temp;
const agentDir = join(temp, "agent");
process.env.PI_CODING_AGENT_DIR = agentDir;
const cwd = join(temp, "project");
mkdirSync(cwd, { recursive: true });
mkdirSync(agentDir, { recursive: true });
writeFileSync(
	join(agentDir, "pi-codex-conversion.json"),
	JSON.stringify({ executionMode: "ts" }),
);
writeFileSync(join(cwd, "sample.ts"), "export const delta = 17;\n");
const offline = fauxProvider({
	provider: "offline",
	models: [{ id: "gpt-6.3-astra" }],
});
const modelRuntime = await ModelRuntime.create({
	modelsPath: null,
	allowModelNetwork: false,
	refreshOnCreate: false,
});
modelRuntime.registerNativeProvider(offline.provider);
const settingsManager = SettingsManager.inMemory({
	retry: { enabled: false },
	compaction: { enabled: false },
});
const runtime = await createAgentSessionRuntime(
	async ({ sessionManager }) => {
		const services = await createAgentSessionServices({
			cwd,
			agentDir,
			modelRuntime,
			settingsManager,
			resourceLoaderOptions: {
				noExtensions: true,
				noSkills: true,
				noContextFiles: true,
				noPromptTemplates: true,
				noThemes: true,
				additionalExtensionPaths: [resolve("packages/pi-extensions")],
			},
		});
		const result = await createAgentSessionFromServices({
			services,
			sessionManager,
			model: offline.getModel(),
		});
		return { ...result, services, diagnostics: services.diagnostics };
	},
	{ cwd, agentDir, sessionManager: SessionManager.inMemory(cwd) },
);
const session = runtime.session;
const errors = [];
const tool = async (name, args) => {
	let output;
	offline.setResponses([
		() =>
			fauxAssistantMessage([fauxToolCall(name, args)], {
				stopReason: "toolUse",
			}),
		(c) => {
			const last = c.messages.findLast((m) => m.role === "toolResult");
			output = last?.content
				.filter((p) => p.type === "text")
				.map((p) => p.text)
				.join("\n");
			return fauxAssistantMessage("done");
		},
	]);
	await session.prompt("Run " + name + " in isolated project.");
	assert.equal(typeof output, "string", session.messages.at(-1)?.errorMessage);
	console.log(name, JSON.stringify(output.slice(0, 350)));
	return output;
};
try {
	await session.bindExtensions({
		onError: (e) => errors.push(e.message ?? e.error),
	});
	assert.match(
		await tool("exec", {
			code: 'import { delta } from "./sample.ts"; const retained = delta + 25; text(retained)',
		}),
		/\b42\b/,
	);
	const invalid = await tool("exec", {
		code: 'import {writeFileSync} from "node:fs"; writeFileSync("forbidden.txt","ran"); const bad: number = "no"',
	});
	assert.match(invalid, /TS2322|not assignable/);
	assert.equal(existsSync(join(cwd, "forbidden.txt")), false);
	await tool("notebook", { input: JSON.stringify({ action: "checkpoint" }) });
	const restarted = await tool("notebook", {
		input: JSON.stringify({ action: "restart" }),
	});
	assert.match(restarted, /restart|restored/i);
	const result = await tool("exec", {
		code: 'import {writeFileSync} from "node:fs"; writeFileSync("ok.txt",String(retained)); text(retained)',
	});
	assert.match(result, /\b42\b/);
	assert.equal(readFileSync(join(cwd, "ok.txt"), "utf8"), "42");
	assert.deepEqual(errors, []);
	console.log(
		"PASS local module, rejected before side effects, restored checkpoint, wrote 42",
	);
} finally {
	await runtime.dispose();
	rmSync(temp, { recursive: true, force: true });
	console.log("Runtime disposed");
}
