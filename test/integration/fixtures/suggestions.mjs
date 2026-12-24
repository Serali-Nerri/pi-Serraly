import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import {
	createAgentSession,
	createEventBus,
	DefaultResourceLoader,
	initTheme,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
	Editor,
	getKeybindings,
	stripTerminalSequences,
} from "@earendil-works/pi-tui";
import { root } from "../../../scripts/lib/workspace.mjs";
import observeRequests, { model } from "./codex-tools-extension.mjs";

test(
	"Suggestions observes UI timing before capturing the settled leaf",
	{ timeout: 15000 },
	async (t) => {
		initTheme("dark", false);
		const cwd = join(process.env.HOME, "work");
		const agentDir = process.env.PI_CODING_AGENT_DIR;
		const sessionManager = SessionManager.inMemory(cwd);
		const eventBus = createEventBus();
		let requests = 0;
		eventBus.on("fixture:model-request", () => requests++);
		const settingsManager = SettingsManager.inMemory({});
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			eventBus,
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			additionalExtensionPaths: [
				join(root, "pi/extensions/auto-trees"),
				join(root, "pi/extensions/ui"),
				join(root, "node_modules/@howaboua/pi-suggestions"),
			],
			extensionFactories: [
				observeRequests,
				(pi) => {
					const stop = pi.on("agent_before_settle", (event) => {
						stop();
						return {
							entries: [
								...event.entries,
								{
									type: "custom_message",
									customType: "fixture",
									content: "Continue.",
									display: false,
								},
							],
							continue: true,
						};
					});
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
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			modelRuntime,
			settingsManager,
			sessionManager,
			resourceLoader,
			model,
		});
		t.after(async () => {
			await session.extensionRunner.emit({
				type: "session_shutdown",
				reason: "quit",
			});
			session.dispose();
			await modelRuntime.dispose();
		});

		let inner;
		let editor;
		let factory = (tui, theme) => {
			inner = new Editor(tui, theme);
			inner.focused = true;
			return inner;
		};
		const errors = [];
		const notices = [];
		await session.bindExtensions({
			mode: "tui",
			onError: (error) => errors.push(error),
			uiContext: {
				getEditorComponent: () => factory,
				setEditorComponent(next) {
					factory = next;
				},
				getEditorText: () => editor?.getText() ?? "",
				setFooter() {},
				notify: (message, level) =>
					(level === "info" ? notices : errors).push(message),
			},
		});
		await session.setModel(model);
		assert.deepEqual(errors, []);
		editor = factory(
			{ requestRender() {}, terminal: { rows: 24 } },
			{ borderColor: (text) => text },
			getKeybindings(),
		);
		const submitted = [];
		editor.onSubmit = (text) => submitted.push(text);
		const draft = () =>
			editor.render(80).map(stripTerminalSequences).join("\n");
		const completions = () =>
			sessionManager
				.getBranch()
				.filter(
					(entry) =>
						entry.type === "custom" &&
						entry.customType === "pi-ui-activity-completion",
				);
		t.mock.timers.enable({ apis: ["setTimeout"] });
		await session.prompt("Make a plan.");
		assert.deepEqual(errors, []);
		assert.equal(completions().length, 1);
		t.mock.timers.tick(499);
		assert.equal(
			requests,
			2,
			"a continuation must not trigger its own prediction",
		);
		t.mock.timers.tick(1);
		await flush();
		assert.deepEqual(errors, []);
		assert.equal(requests, 3);
		assert.match(draft(), /Synthetic response/);
		assert.equal(editor.getText(), "");
		editor.handleInput("\x1b[C");
		assert.equal(editor.getText(), "Synthetic response");
		assert.deepEqual(submitted, []);

		editor.setText("");
		const answer = sessionManager
			.getBranch()
			.findLast(
				(entry) =>
					entry.type === "message" && entry.message.role === "assistant",
			);
		assert.equal(sessionManager.getLeafEntry().kind, "suggestions");
		await session.prompt("/marker");
		assert.ok(notices.includes("Marker set"));
		assert.equal(
			sessionManager.getLabel(answer.id),
			"marker",
			"Suggestions usage is not a conversation point",
		);

		await session.prompt("Review the plan.");
		t.mock.timers.tick(500);
		await flush();
		assert.match(draft(), /Synthetic response/);
		const delegated = t.mock.method(inner, "handleInput");
		editor.handleInput("\t");
		assert.equal(delegated.mock.calls[0].arguments[0], "\t");
		assert.equal(editor.getText(), "");
		assert.deepEqual(submitted, []);

		await session.prompt("Compare alternatives.");
		sessionManager.appendCustomMessageEntry(
			"notes-compaction:window:v1",
			"New window",
			true,
			{
				protocol: 1,
				kind: "window",
				trim: true,
				identity: {
					firstWindowId: "initial",
					currentWindowId: "next",
					windowNumber: 1,
				},
			},
		);
		t.mock.timers.tick(500);
		await flush();
		assert.equal(
			requests,
			6,
			"a changed Notes window invalidates a pending prediction",
		);
		assert.doesNotMatch(draft(), /Synthetic response/);
		assert.deepEqual(errors, []);
	},
);
