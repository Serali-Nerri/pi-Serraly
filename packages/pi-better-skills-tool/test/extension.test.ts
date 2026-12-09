import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	getCurrentSystemPrompt,
	type Model,
} from "@earendil-works/pi-ai";
import {
	type AgentSession,
	CONFIG_DIR_NAME,
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
	type AutocompleteProvider,
	CombinedAutocompleteProvider,
} from "@earendil-works/pi-tui";
import { SkillIndex } from "../src/mentions/index-store.js";

function isolatedDirectory(t: TestContext): string {
	const root = mkdtempSync(join(tmpdir(), "better-skills-host-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

function writeSkill(root: string, name: string, manual = false): string {
	const directory = join(root, name);
	mkdirSync(directory, { recursive: true });
	const path = join(directory, "SKILL.md");
	const visibility = manual ? "disable-model-invocation: true\n" : "";
	writeFileSync(
		path,
		`---\nname: ${name}\ndescription: Fixture ${name}\n${visibility}---\n\nInstructions for ${name}.\n`,
	);
	return path;
}

function userTexts(messages: AgentSession["messages"]): string[] {
	return messages.flatMap((message) => {
		if (message.role !== "user") return [];
		if (typeof message.content === "string") return [message.content];
		return message.content.flatMap((item) =>
			item.type === "text" ? [item.text] : [],
		);
	});
}

test("the empty-host fallback uses the latest project and trust without losing manual skills", (t) => {
	const root = isolatedDirectory(t);
	const originalAgentDir = process.env["PI_CODING_AGENT_DIR"];
	process.env["PI_CODING_AGENT_DIR"] = join(root, "agent");
	t.after(() => {
		if (originalAgentDir === undefined)
			delete process.env["PI_CODING_AGENT_DIR"];
		else process.env["PI_CODING_AGENT_DIR"] = originalAgentDir;
	});
	const first = join(root, "first");
	const second = join(root, "second");
	const firstPath = writeSkill(
		join(first, CONFIG_DIR_NAME, "skills"),
		"current",
		true,
	);
	const secondPath = writeSkill(
		join(second, CONFIG_DIR_NAME, "skills"),
		"current",
	);
	const index = new SkillIndex();
	const host = { getCommands: () => [] };
	index.refreshFromHost(host, { cwd: first, isProjectTrusted: () => true });
	assert.equal(index.resolveByName("current")?.filePath, firstPath);
	assert.equal(index.resolveByName("current")?.disableModelInvocation, true);
	index.updateFromSystemPrompt([], first);
	assert.equal(index.resolveByName("current")?.filePath, firstPath);
	index.refreshFromHost(host, { cwd: second, isProjectTrusted: () => true });
	assert.equal(index.resolveByName("current")?.filePath, secondPath);
	index.refreshFromHost(host, { cwd: second, isProjectTrusted: () => false });
	assert.equal(index.resolveByName("current"), undefined);
});

test(
	"released Pi completes discovered skills and delivers idle and queued mentions",
	{ timeout: 20_000 },
	async (t) => {
		const root = isolatedDirectory(t);
		const cwd = join(root, "workspace");
		const agentDir = join(root, "agent");
		const skillRoot = join(cwd, CONFIG_DIR_NAME, "skills");
		const alpha = writeSkill(skillRoot, "alpha");
		writeSkill(skillRoot, "manual", true);
		const discovered = writeSkill(join(root, "contributed"), "discovered");
		const references = join(skillRoot, "alpha", "references");
		mkdirSync(references);
		writeFileSync(join(references, "guide.md"), "Example guide.");
		mkdirSync(agentDir);
		const settingsManager = SettingsManager.inMemory(
			{ steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" },
			{ projectTrusted: true },
		);
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			noExtensions: true,
			additionalExtensionPaths: [
				fileURLToPath(new URL("../index.ts", import.meta.url)),
			],
			extensionFactories: [
				(pi) => {
					pi.on("resources_discover", () => ({ skillPaths: [discovered] }));
				},
			],
		});
		await resourceLoader.reload();
		assert.deepEqual(resourceLoader.getExtensions().errors, []);
		const modelRuntime = await ModelRuntime.create({
			authPath: join(agentDir, "auth.json"),
			modelsPath: null,
			allowModelNetwork: false,
			refreshOnCreate: false,
		});
		const model: Model<"openai-completions"> = {
			id: "offline-skills",
			name: "Offline test model",
			api: "openai-completions",
			provider: "skills-test",
			baseUrl: "https://synthetic.invalid",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 8192,
			maxTokens: 256,
		};
		const heldPrompt = "Hold the response to test steering";
		const pausedResponse = Promise.withResolvers<() => void>();
		const requests: { systemPrompt: string; users: string[] }[] = [];
		modelRuntime.registerProvider(model.provider, {
			api: model.api,
			baseUrl: model.baseUrl,
			apiKey: "synthetic-test-key",
			models: [model],
			streamSimple(_model, context) {
				const users = userTexts(context.messages);
				requests.push({
					systemPrompt: getCurrentSystemPrompt(context.messages),
					users,
				});
				const response: AssistantMessage = {
					role: "assistant",
					api: model.api,
					model: model.id,
					provider: model.provider,
					content: [{ type: "text", text: "Offline response" }],
					stopReason: "stop",
					timestamp: Date.now(),
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: {
							input: 0,
							output: 0,
							cacheRead: 0,
							cacheWrite: 0,
							total: 0,
						},
					},
				};
				const stream = createAssistantMessageEventStream();
				stream.push({ type: "start", partial: response });
				const finish = () => {
					stream.push({ type: "done", reason: "stop", message: response });
					stream.end();
				};
				if (users.at(-1) === heldPrompt) pausedResponse.resolve(finish);
				else finish();
				return stream;
			},
		});
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model,
			modelRuntime,
			settingsManager,
			resourceLoader,
			sessionManager: SessionManager.inMemory(cwd),
		});
		t.after(() => session.dispose());

		const commands = resourceLoader
			.getSkills()
			.skills.map(({ name }) => ({ name: "skill:" + name }));
		assert.ok(!commands.some(({ name }) => name === "skill:discovered"));
		let autocomplete: AutocompleteProvider = new CombinedAutocompleteProvider(
			[{ name: "review" }, ...commands],
			cwd,
		);
		const errors: unknown[] = [];
		await session.bindExtensions({
			mode: "tui",
			uiContext: {
				...session.extensionRunner.createContext().ui,
				addAutocompleteProvider(wrap) {
					autocomplete = wrap(autocomplete);
				},
			},
			onError(error) {
				errors.push(error);
			},
		});
		const options = { signal: new AbortController().signal };
		const mentions = await autocomplete.getSuggestions(["$man"], 0, 4, options);
		assert.deepEqual(
			mentions?.items.map((item) => item.value),
			["$manual"],
		);
		const lateMentions = await autocomplete.getSuggestions(
			["$disc"],
			0,
			5,
			options,
		);
		assert.deepEqual(
			lateMentions?.items.map((item) => item.value),
			["$discovered"],
		);
		const slash = await autocomplete.getSuggestions(["/"], 0, 1, options);
		assert.deepEqual(
			slash?.items.map((item) => item.value),
			["review"],
		);
		assert.match(session.systemPrompt, /<available_skills>/);

		const original = "用$manual和$alpha审查 $manual";
		await session.prompt(original);
		const slashInput = "/skill:alpha and $manual";
		await session.prompt(slashInput);
		assert.equal(session.isIdle, true);
		assert.equal(requests.length, 2);
		assert.ok(requests[1]?.users.includes(slashInput));
		assert.deepEqual(userTexts(session.messages), [original, slashInput]);
		const delivered = session.messages.flatMap((message) =>
			message.role === "custom" &&
			message.customType === "better-skills:mention"
				? [message.content]
				: [],
		);
		assert.equal(delivered.length, 2);
		const first = delivered[0];
		assert.ok(typeof first === "string");
		assert.ok(
			first.indexOf('<skill name="manual"') <
				first.indexOf('<skill name="alpha"'),
		);
		assert.equal(first.split("Instructions for manual.").length, 2);
		assert.ok(first.includes('location="' + alpha + '"'));
		assert.match(first, /references\/guide\.md/);
		const repeat = delivered[1];
		assert.ok(typeof repeat === "string");
		assert.match(repeat, /Instructions for manual\./);
		assert.doesNotMatch(repeat, /Instructions for alpha\./);

		const steer = "/skill:alpha steer with $manual";
		const followUp = "/skill:manual follow up with $alpha";
		const running = session.prompt(heldPrompt);
		const finish = await Promise.race([
			pausedResponse.promise,
			running.then(() => assert.fail("the response did not pause")),
		]);
		try {
			assert.equal(await session.followUp(followUp), "queued");
			assert.equal(await session.steer(steer), "queued");
		} finally {
			finish();
			await running;
		}
		assert.equal(requests.length, 5);
		const steered = requests[3]?.users.at(-1);
		const followed = requests[4]?.users.at(-1);
		assert.ok(steered?.startsWith(steer + '\n\n<skill name="manual"'));
		assert.ok(followed?.startsWith(followUp + '\n\n<skill name="alpha"'));
		assert.deepEqual(userTexts(session.messages), [
			original,
			slashInput,
			heldPrompt,
			steered,
			followed,
		]);
		for (const { systemPrompt } of requests) {
			assert.doesNotMatch(systemPrompt, /<available_skills>/);
		}

		const tool = session.getToolDefinition("skills");
		assert.ok(tool);
		const result = await tool.execute(
			"list",
			{},
			undefined,
			undefined,
			session.extensionRunner.createToolContext("list", undefined),
		);
		const catalog = result.content[0];
		assert.equal(catalog?.type, "text");
		assert.match(catalog.text, /alpha: Fixture alpha/);
		assert.doesNotMatch(catalog.text, /manual: Fixture manual/);
		assert.deepEqual(errors, []);
	},
);
