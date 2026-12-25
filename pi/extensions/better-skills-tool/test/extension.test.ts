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
	type ExtensionFactory,
	getPackageDir,
	initTheme,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
	type AutocompleteProvider,
	CombinedAutocompleteProvider,
	stripTerminalSequences,
} from "@earendil-works/pi-tui";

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

async function offlineSkillSession(
	t: TestContext,
	{
		cli,
		initialMode,
		noSkills = false,
		precedingExtension,
		followingExtension,
		retryOnce = false,
	}: {
		cli?: "watch" | "explicit";
		initialMode?: string;
		noSkills?: boolean;
		precedingExtension?: string;
		followingExtension?: ExtensionFactory;
		retryOnce?: boolean;
	} = {},
) {
	const cleanup = new AsyncDisposableStack();
	t.after(() => cleanup.disposeAsync());
	const root = isolatedDirectory(t);
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	const skillRoot = join(cwd, CONFIG_DIR_NAME, "skills");
	const alpha = writeSkill(skillRoot, "alpha");
	writeSkill(skillRoot, "manual", true);
	writeSkill(skillRoot, "poteto-mode", true);
	writeSkill(skillRoot, "other");
	const discovered = writeSkill(join(root, "contributed"), "discovered");
	const team = join(cwd, ".agents", "skills", "team");
	if (cli === "watch") {
		writeSkill(join(cwd, ".agents", "skills"), "team");
		writeFileSync(join(team, ".gitignore"), "SKILL.md\n");
		writeFileSync(
			join(team, "helper.md"),
			"---\nname: helper\ndescription: Helper skill\n---\n",
		);
		writeFileSync(
			join(team, "old.md"),
			"---\nname: old\ndescription: Old skill\n---\n",
		);
	}
	if (cli) {
		const argv = process.argv;
		process.argv = [
			process.execPath,
			join(getPackageDir(), "dist", "bundle", "cli.js"),
			...(cli === "explicit"
				? ["--no-skills", "--skill", discovered]
				: ["--", "--no-skills"]),
		];
		t.after(() => {
			process.argv = argv;
		});
		writeFileSync(
			join(cwd, CONFIG_DIR_NAME, "settings.json"),
			JSON.stringify({ skills: ["!skills/excluded"] }),
		);
	}
	const references = join(skillRoot, "alpha", "references");
	mkdirSync(references);
	writeFileSync(join(references, "guide.md"), "Example guide.");
	mkdirSync(agentDir);
	const settingsManager = SettingsManager.inMemory(
		{
			steeringMode: "one-at-a-time",
			followUpMode: "one-at-a-time",
			retry: { enabled: true, maxRetries: 1, baseDelayMs: 50 },
		},
		{ projectTrusted: true },
	);
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		noExtensions: true,
		noSkills,
		additionalSkillPaths: cli === "explicit" ? [discovered] : [],
		additionalExtensionPaths: [
			...(precedingExtension ? [precedingExtension] : []),
			fileURLToPath(new URL("../index.ts", import.meta.url)),
		],
		extensionFactories: [
			(pi) => {
				if (!noSkills)
					pi.on("resources_discover", () => ({ skillPaths: [discovered] }));
			},
			...(followingExtension ? [followingExtension] : []),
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
	cleanup.defer(() => modelRuntime.dispose());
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
			if (retryOnce && requests.length === 1) {
				stream.push({
					type: "error",
					reason: "error",
					error: {
						...response,
						content: [],
						stopReason: "error",
						errorMessage: "429 Too Many Requests",
					},
				});
				stream.end();
				return stream;
			}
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
	const sessionManager = SessionManager.inMemory(cwd);
	if (initialMode)
		sessionManager.appendCustomEntry("better-skills:mode", initialMode);
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		model,
		modelRuntime,
		settingsManager,
		resourceLoader,
		sessionManager,
	});
	cleanup.defer(() => session.dispose());
	cleanup.defer(async () => {
		await session.extensionRunner.emit({
			type: "session_shutdown",
			reason: "quit",
		});
	});

	const commands = resourceLoader
		.getSkills()
		.skills.map(({ name }) => ({ name: "skill:" + name }));
	let autocomplete: AutocompleteProvider = new CombinedAutocompleteProvider(
		[{ name: "review" }, ...commands],
		cwd,
	);
	const errors: unknown[] = [];
	const statuses: (string | undefined)[] = [];
	const notices: string[] = [];
	initTheme("dark");
	await session.bindExtensions({
		mode: "tui",
		uiContext: {
			...session.extensionRunner.createContext().ui,
			addAutocompleteProvider(wrap) {
				autocomplete = wrap(autocomplete);
			},
			setStatus(key, text) {
				if (key === "skill-mode")
					statuses.push(
						text === undefined ? undefined : stripTerminalSequences(text),
					);
			},
			notify(message) {
				notices.push(message);
			},
		},
		onError(error) {
			errors.push(error);
		},
	});
	return {
		session,
		sessionManager,
		requests,
		statuses,
		notices,
		errors,
		heldPrompt,
		pausedResponse,
		commands,
		autocomplete,
		alpha,
		skillRoot,
		team,
	};
}

test(
	"an empty Pi skill list leaves project files out of mentions, mode and the tool",
	{ timeout: 20_000 },
	async (t) => {
		const { session, requests, notices, autocomplete, errors } =
			await offlineSkillSession(t, { noSkills: true });
		const options = { signal: new AbortController().signal };
		assert.equal(
			await autocomplete.getSuggestions(["$man"], 0, 4, options),
			null,
		);
		await session.prompt("/skill-mode manual");
		assert.match(notices.at(-1) ?? "", /not loaded/);
		await session.prompt("Use $manual");
		assert.doesNotMatch(
			requests[0]?.systemPrompt ?? "",
			/<skills>|<skill_mode>/,
		);
		assert.ok(
			!session.messages.some(
				(message) =>
					message.role === "custom" &&
					message.customType === "better-skills:mention",
			),
		);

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
		assert.match(catalog.text, /No skills listed/);
		assert.deepEqual(errors, []);
	},
);

test(
	"tool selection controls the catalog but not mentions or skill mode",
	{ timeout: 20_000 },
	async (t) => {
		const { session, requests, errors } = await offlineSkillSession(t, {
			initialMode: "manual",
		});
		const latestPrompt = () => requests.at(-1)?.systemPrompt ?? "";
		session.setActiveToolsByName(["read"]);
		await session.prompt("Use the native reader");
		assert.match(latestPrompt(), /<available_skills>/);
		assert.doesNotMatch(latestPrompt(), /tools\.skills/);

		session.setActiveToolsByName([]);
		await session.prompt("Use $alpha");
		assert.doesNotMatch(latestPrompt(), /<skills>|tools\.skills/);
		assert.match(latestPrompt(), /Instructions for manual\./);
		assert.match(
			requests.at(-1)?.users.join("\n") ?? "",
			/<skill name="alpha"/,
		);

		session.setActiveToolsByName(["skills"]);
		await session.prompt("Use the skills tool");
		assert.match(latestPrompt(), /alpha: Fixture alpha/);
		assert.deepEqual(errors, []);
	},
);

test(
	"before_agent_start tool changes switch the catalog on the same request",
	{ timeout: 20_000 },
	async (t) => {
		const { session, requests, errors } = await offlineSkillSession(t, {
			followingExtension(pi) {
				pi.on("before_agent_start", (event) => {
					if (event.messageType === "user") pi.setActiveTools([event.prompt]);
				});
			},
		});
		session.setActiveToolsByName(["read"]);
		await session.prompt("skills");
		await session.prompt("read");

		assert.deepEqual(errors, []);
		const first = requests[0]?.systemPrompt ?? "";
		assert.match(first, /alpha: Fixture alpha/);
		assert.doesNotMatch(first, /<available_skills>/);
		const second = requests[1]?.systemPrompt ?? "";
		assert.match(second, /<available_skills>/);
		assert.doesNotMatch(second, /tools\.skills/);
	},
);

test(
	"released Pi completes discovered skills and delivers idle and queued mentions",
	{ timeout: 20_000 },
	async (t) => {
		const {
			session,
			requests,
			errors,
			heldPrompt,
			pausedResponse,
			commands,
			autocomplete,
			alpha,
		} = await offlineSkillSession(t);
		assert.ok(!commands.some(({ name }) => name === "skill:discovered"));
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
		for (const { systemPrompt } of requests) {
			assert.ok(systemPrompt.includes(`<skills>\n${catalog.text}\n</skills>`));
		}
		assert.deepEqual(errors, []);
	},
);

test(
	"released Pi pins manual skills, deduplicates mentions, and patches mode changes",
	{ timeout: 20_000 },
	async (t) => {
		const {
			session,
			requests,
			statuses,
			notices,
			errors,
			heldPrompt,
			pausedResponse,
		} = await offlineSkillSession(t);
		const latestPrompt = () => requests.at(-1)?.systemPrompt ?? "";
		const modePatches = () =>
			session.messages.flatMap((message) => {
				const section =
					message.role === "system"
						? message.sections?.["skill_mode"]
						: undefined;
				return section === undefined ? [] : [section];
			});

		assert.deepEqual(statuses, [undefined]);
		await session.prompt("/skill-mode poteto-mode");
		assert.equal(statuses.at(-1), "mode: poteto-mode");
		await session.prompt("Use $poteto-mode and $other");
		const mentions = session.messages.flatMap((message) =>
			message.role === "custom" &&
			message.customType === "better-skills:mention"
				? [message.content]
				: [],
		);
		assert.equal(mentions.length, 1);
		assert.ok(typeof mentions[0] === "string");
		assert.match(mentions[0], /<skill name="other"/);
		assert.doesNotMatch(mentions[0], /<skill name="poteto-mode"/);
		assert.match(
			latestPrompt(),
			/<skill_mode>[\s\S]*Instructions for poteto-mode\./,
		);
		assert.match(
			modePatches()[0] ?? "",
			/^<skill_mode>\nActive skill mode: poteto-mode\./,
		);

		await session.prompt("Continue in this mode");
		assert.match(
			latestPrompt(),
			/<skill_mode>[\s\S]*Instructions for poteto-mode\./,
		);
		assert.equal(modePatches().length, 1);

		const running = session.prompt(heldPrompt);
		const finish = await Promise.race([
			pausedResponse.promise,
			running.then(() => assert.fail("the response did not pause")),
		]);
		try {
			await session.prompt("/skill-mode other");
			assert.equal(statuses.at(-1), "mode: other");
			assert.equal(
				notices.at(-1),
				"Skill mode: other (takes effect on next turn)",
			);
			assert.equal(
				await session.steer("Steer with $poteto-mode and $other"),
				"queued",
			);
		} finally {
			finish();
			await running;
		}
		assert.match(latestPrompt(), /Active skill mode: poteto-mode\./);
		const steered = requests.at(-1)?.users.at(-1) ?? "";
		assert.match(steered, /<skill name="other"/);
		assert.doesNotMatch(steered, /<skill name="poteto-mode"/);

		await session.prompt("Use the switched mode");
		assert.match(
			modePatches().at(-1) ?? "",
			/^<skill_mode>\nActive skill mode: other\./,
		);
		assert.match(latestPrompt(), /<skill_mode>[\s\S]*Instructions for other\./);
		assert.doesNotMatch(latestPrompt(), /Instructions for poteto-mode\./);

		await session.prompt("/skill-mode off");
		assert.equal(statuses.at(-1), undefined);
		await session.prompt("Continue without a mode");
		assert.equal(modePatches().at(-1), null);
		assert.doesNotMatch(latestPrompt(), /<skill_mode>/);
		assert.deepEqual(errors, []);
	},
);

test(
	"released Pi restores skill mode by branch and after compaction",
	{ timeout: 20_000 },
	async (t) => {
		const { session, requests, sessionManager, statuses, errors } =
			await offlineSkillSession(t, { initialMode: "not-loaded" });
		const latestPrompt = () => requests.at(-1)?.systemPrompt ?? "";
		assert.deepEqual(statuses, ["mode: not-loaded (missing)"]);
		await session.prompt("/skill-mode off");
		await session.prompt("Before the mode was pinned");
		const beforeEnable = sessionManager.getLeafId();
		assert.ok(beforeEnable);
		await session.prompt("/skill-mode poteto-mode");
		await session.prompt("Shared checkpoint with the mode");
		const afterEnable = sessionManager.getLeafId();
		assert.ok(afterEnable);
		await session.prompt("Branch A");
		const branchA = sessionManager.getLeafId();
		assert.ok(branchA);

		assert.equal((await session.navigateTree(beforeEnable)).cancelled, false);
		assert.equal(statuses.at(-1), undefined);
		await session.prompt("Branch before the mode was pinned");
		assert.doesNotMatch(latestPrompt(), /<skill_mode>/);

		assert.equal((await session.navigateTree(afterEnable)).cancelled, false);
		assert.equal(statuses.at(-1), "mode: poteto-mode");
		await session.prompt("Branch B inherits the mode");
		assert.match(latestPrompt(), /Active skill mode: poteto-mode\./);
		await session.prompt("/skill-mode off");
		await session.prompt("Branch B no longer has a mode");
		assert.doesNotMatch(latestPrompt(), /<skill_mode>/);

		assert.equal((await session.navigateTree(branchA)).cancelled, false);
		assert.equal(statuses.at(-1), "mode: poteto-mode");
		const firstKept = sessionManager
			.getBranch()
			.findLast(
				(entry) => entry.type === "message" && entry.message.role === "user",
			);
		assert.ok(firstKept);
		sessionManager.appendCompaction(
			"Earlier turns summarized.",
			firstKept.id,
			100,
		);
		await session.prompt("Continue after compaction");
		assert.ok(
			!requests.at(-1)?.users.includes("Shared checkpoint with the mode"),
		);
		assert.match(
			latestPrompt(),
			/<skill_mode>[\s\S]*Instructions for poteto-mode\./,
		);
		assert.deepEqual(errors, []);
	},
);

test(
	"an earlier full prompt override preserves project text and owns the skill sections",
	{ timeout: 20_000 },
	async (t) => {
		const precedingExtension = join(isolatedDirectory(t), "force-prompt.mjs");
		const forcedPrompt = [
			"<project_context>",
			"项目规定：技能目录使用 `<skills>` 标签。",
			"这里还有其他重要的项目指令。",
			"</project_context>",
			"",
			"<skills>",
			"真正的技能目录",
			"</skills>",
		].join("\n");
		writeFileSync(
			precedingExtension,
			`export default (pi) => pi.on("before_agent_start", () => ({ systemPrompt: ${JSON.stringify(forcedPrompt)} }));`,
		);
		const { session, requests, errors } = await offlineSkillSession(t, {
			precedingExtension,
		});
		await session.prompt("/skill-mode poteto-mode");
		await session.prompt("Use $poteto-mode and $other");
		const request = requests.at(-1);
		assert.ok(request);
		assert.equal(request.systemPrompt, forcedPrompt);
		assert.match(request.users.join("\n"), /<skill name="other"/);
		assert.match(request.users.join("\n"), /<skill name="poteto-mode"/);

		await session.prompt("/skill-mode off");
		await session.prompt("Continue without a mode");
		assert.equal(requests.at(-1)?.systemPrompt, forcedPrompt);
		assert.deepEqual(errors, []);
	},
);

test(
	"released Pi deduplicates a follow-up queued during retry backoff",
	{ timeout: 20_000 },
	async (t) => {
		const { session, requests, errors } = await offlineSkillSession(t, {
			retryOnce: true,
		});
		await session.prompt("/skill-mode poteto-mode");
		const backoff = Promise.withResolvers<void>();
		let willRetry = false;
		const unsubscribe = session.subscribe((event) => {
			if (event.type === "agent_end" && event.willRetry) willRetry = true;
			if (event.type === "auto_retry_start") backoff.resolve();
		});
		const running = session.prompt("Start a rate-limited turn");
		const followUp = "Follow up with $poteto-mode and $other";
		try {
			await Promise.race([
				backoff.promise,
				running.then(() =>
					assert.fail("the provider error did not trigger retry backoff"),
				),
			]);
			assert.ok(willRetry);
			assert.equal(session.isRetrying, true);
			assert.equal(await session.followUp(followUp), "queued");
		} finally {
			unsubscribe();
			await running;
		}
		const request = requests.at(-1);
		assert.ok(request);
		assert.match(request.systemPrompt, /Active skill mode: poteto-mode\./);
		const delivered = request.users.at(-1) ?? "";
		assert.ok(delivered.startsWith(followUp));
		assert.match(delivered, /<skill name="other"/);
		assert.doesNotMatch(delivered, /<skill name="poteto-mode"/);
		assert.deepEqual(errors, []);
	},
);

test(
	"released Pi marks the active mode missing when the skill file disappears",
	{ timeout: 20_000 },
	async (t) => {
		const { session, statuses, requests, alpha, errors } =
			await offlineSkillSession(t, { initialMode: "alpha" });
		assert.deepEqual(statuses, ["mode: alpha"]);
		await session.prompt("Use the current mode");
		assert.match(
			requests.at(-1)?.systemPrompt ?? "",
			/Active skill mode: alpha\./,
		);

		rmSync(alpha);
		await session.prompt("Continue after the skill was deleted");
		assert.equal(statuses.at(-1), "mode: alpha (missing)");
		assert.doesNotMatch(requests.at(-1)?.systemPrompt ?? "", /<skill_mode>/);
		assert.deepEqual(errors, []);
	},
);

test(
	"released Pi refreshes the footer when a late-discovered skill becomes available",
	{ timeout: 20_000 },
	async (t) => {
		const { session, statuses, requests, errors } = await offlineSkillSession(
			t,
			{ initialMode: "discovered" },
		);
		assert.deepEqual(statuses, ["mode: discovered (missing)"]);
		await session.prompt("Use the discovered mode");
		assert.equal(statuses.at(-1), "mode: discovered");
		assert.match(
			requests.at(-1)?.systemPrompt ?? "",
			/Active skill mode: discovered\./,
		);
		assert.deepEqual(errors, []);
	},
);

test(
	"the standard CLI refreshes changed sources and reports new visible names once",
	{ timeout: 20_000 },
	async (t) => {
		const { session, requests, autocomplete, errors, skillRoot, team } =
			await offlineSkillSession(t, { cli: "watch" });
		const notices = () =>
			session.messages.flatMap((m) =>
				m.role === "custom" && m.customType === "better-skills-catalog"
					? [m.content]
					: [],
			);
		await session.prompt("baseline");
		assert.deepEqual(notices(), []);
		assert.match(requests[0]?.systemPrompt ?? "", /Old skill/);
		rmSync(join(team, "old.md"));
		writeFileSync(
			join(team, "new.md"),
			"---\nname: new\ndescription: New skill\n---\n",
		);
		writeFileSync(
			join(team, "..", "top.md"),
			"---\nname: top\ndescription: Not a skill\n---\n",
		);
		writeSkill(skillRoot, "late");
		writeSkill(skillRoot, "hidden", true);
		writeSkill(skillRoot, "excluded");
		const options = { signal: new AbortController().signal };
		async function waitFor(name: string, listed: boolean) {
			const prefix = "$" + name;
			const deadline = Date.now() + 5000;
			while (Date.now() < deadline) {
				const result = await autocomplete.getSuggestions(
					[prefix],
					0,
					prefix.length,
					options,
				);
				if (!!result === listed) return;
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			assert.fail("skill membership did not update: " + name);
		}
		await waitFor("late", true);
		await waitFor("new", true);
		await waitFor("helper", true);
		await waitFor("old", false);
		await waitFor("hidden", true);
		assert.equal(
			await autocomplete.getSuggestions(["$excluded"], 0, 9, options),
			null,
		);
		await session.prompt("Use $hidden");
		assert.match(
			requests.at(-1)?.users.join("\n") ?? "",
			/Instructions for hidden/,
		);
		assert.doesNotMatch(requests.at(-1)?.systemPrompt ?? "", /Fixture late/);
		assert.deepEqual(notices(), ["New skills: late, new"]);
		writeSkill(skillRoot, "late");
		rmSync(join(skillRoot, "alpha"), { recursive: true });
		await waitFor("alpha", false);
		await session.prompt("next");
		assert.deepEqual(notices(), ["New skills: late, new"]);
		assert.deepEqual(errors, []);
	},
);

test(
	"--no-skills keeps explicit --skill paths without catalog reminders",
	{ timeout: 20_000 },
	async (t) => {
		const { session, requests, sessionManager, errors } =
			await offlineSkillSession(t, { cli: "explicit", noSkills: true });
		await session.prompt("Use $discovered");
		assert.match(requests[0]?.systemPrompt ?? "", /Fixture discovered/);
		assert.doesNotMatch(requests[0]?.systemPrompt ?? "", /Fixture alpha/);
		assert.match(
			requests[0]?.users.join("\n") ?? "",
			/Instructions for discovered/,
		);
		assert.equal(
			sessionManager
				.getBranch()
				.some(
					(item) =>
						item.type === "custom" &&
						item.customType === "better-skills-catalog",
				),
			false,
		);
		assert.deepEqual(errors, []);
	},
);
