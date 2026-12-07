import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach, type TestContext } from "node:test";
import { setImmediate as flushPromises } from "node:timers/promises";
import {
	createAssistantMessageEventStream,
	type AssistantMessage,
	type Model,
} from "@earendil-works/pi-ai";
import {
	createEventBus,
	SessionManager,
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionEvent,
	type UsageRecord,
} from "@earendil-works/pi-coding-agent";
import {
	Editor,
	getKeybindings,
	stripTerminalSequences,
	type EditorComponent,
	type EditorTheme,
} from "@earendil-works/pi-tui";
import suggestions from "../index.ts";
import { writeConfig, writeInstructions } from "../src/config.js";

type EditorFactory = NonNullable<
	ReturnType<ExtensionContext["ui"]["getEditorComponent"]>
>;

const model: Model<"openai-codex-responses"> = {
	api: "openai-codex-responses",
	provider: "openai-codex",
	id: "gpt-5.4-mini",
	name: "Fixture",
	baseUrl: "https://fixture.invalid",
	reasoning: true,
	input: ["text"],
	contextWindow: 10_000,
	maxTokens: 100,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const draft = "Suggested next step";
const suggestion: AssistantMessage = {
	role: "assistant",
	api: model.api,
	provider: model.provider,
	model: model.id,
	content: [{ type: "text", text: draft }],
	timestamp: 3,
	stopReason: "stop",
	usage: {
		input: 3,
		output: 2,
		totalTokens: 5,
		cacheRead: 0,
		cacheWrite: 0,
		cost: { ...model.cost, total: 0 },
	},
};

let workspace: string;
let previousAgentDir: string | undefined;
beforeEach(() => {
	workspace = mkdtempSync(join(tmpdir(), "suggestions-draft-"));
	previousAgentDir = process.env["PI_CODING_AGENT_DIR"];
	const agentDir = join(workspace, "agent");
	process.env["PI_CODING_AGENT_DIR"] = agentDir;
	mkdirSync(join(agentDir, "suggestions"), { recursive: true });
	writeConfig({
		enabled: true,
		model: { provider: model.provider, id: model.id, reasoning: "off" },
	});
	writeInstructions("Suggest a next step based on the fixture conversation.");
});
afterEach(() => {
	if (previousAgentDir === undefined) delete process.env["PI_CODING_AGENT_DIR"];
	else process.env["PI_CODING_AGENT_DIR"] = previousAgentDir;
	rmSync(workspace, { recursive: true, force: true });
});

async function harness(t: TestContext) {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	t.after(() => t.mock.timers.reset());

	const sessionManager = SessionManager.inMemory(workspace);
	sessionManager.appendMessage({
		role: "user",
		content: "Make a plan.",
		timestamp: 1,
	});
	sessionManager.appendMessage({
		...suggestion,
		content: [{ type: "text", text: "The plan is ready." }],
		timestamp: 2,
	});

	const handlers = new Map<
		string,
		(event: ExtensionEvent, ctx: ExtensionContext) => unknown
	>();
	const usage: UsageRecord[] = [];
	const notices: string[] = [];
	const submissions: string[] = [];
	const pi = {
		events: createEventBus(),
		on(
			name: string,
			handler: (event: ExtensionEvent, ctx: ExtensionContext) => unknown,
		) {
			handlers.set(name, handler);
		},
		registerCommand() {},
		appendUsage(record: UsageRecord) {
			usage.push(record);
		},
	} as unknown as ExtensionAPI;
	suggestions(pi);

	const stream = createAssistantMessageEventStream();
	const streamSimple = t.mock.fn(() => stream);
	let editor: EditorComponent | undefined;
	let factory: EditorFactory | undefined = (tui, theme) => {
		const inner = new Editor(tui, theme);
		inner.focused = true;
		return inner;
	};
	const ui = {
		getEditorComponent: () => factory,
		setEditorComponent(next) {
			factory = next;
		},
		getEditorText: () => editor?.getText() ?? "",
		notify(message) {
			notices.push(message);
		},
	} satisfies Pick<
		ExtensionContext["ui"],
		"getEditorComponent" | "setEditorComponent" | "getEditorText" | "notify"
	>;
	const ctx = {
		cwd: workspace,
		mode: "tui",
		model,
		modelRegistry: { streamSimple, getAvailable: () => [model] },
		sessionManager,
		ui,
		isIdle: () => true,
		hasPendingMessages: () => false,
	} as unknown as ExtensionContext;
	const emit = async (event: ExtensionEvent) => {
		const handler = handlers.get(event.type);
		assert.ok(handler, "missing handler for " + event.type);
		await handler(event, ctx);
	};

	await emit({ type: "session_start", reason: "startup" });
	t.after(() => emit({ type: "session_shutdown", reason: "quit" }));
	const renderFactory = ui.getEditorComponent();
	assert.ok(renderFactory);
	const tui = {
		requestRender() {},
		terminal: { rows: 24 },
	} as Parameters<EditorFactory>[0];
	const plain = (text: string) => text;
	const theme: EditorTheme = {
		borderColor: plain,
		selectList: {
			selectedPrefix: plain,
			selectedText: plain,
			description: plain,
			scrollInfo: plain,
			noMatch: plain,
		},
	};
	// The delegated Editor uses TUI bindings, not the app-specific bindings.
	const draftEditor = renderFactory(
		tui,
		theme,
		getKeybindings() as Parameters<EditorFactory>[2],
	);
	editor = draftEditor;
	draftEditor.onSubmit = (text) => {
		submissions.push(text);
	};
	await emit({ type: "agent_settled", aborted: false });
	return {
		sessionManager,
		stream,
		streamSimple,
		editor: draftEditor,
		usage,
		notices,
		submissions,
	};
}

test("preserves draft when UI-only custom entry advances raw leaf during debounce", async (t) => {
	const {
		sessionManager,
		stream,
		streamSimple,
		editor,
		usage,
		notices,
		submissions,
	} = await harness(t);
	const oldLeaf = sessionManager.getLeafId();
	t.mock.timers.tick(250);
	sessionManager.appendCustomEntry("pi-ui-thinking-duration", {
		messageTimestamp: 1,
		contentIndex: 0,
		durationMs: 30,
	});
	assert.notEqual(sessionManager.getLeafId(), oldLeaf);
	t.mock.timers.tick(249);
	assert.equal(streamSimple.mock.callCount(), 0);
	t.mock.timers.tick(1);
	assert.equal(streamSimple.mock.callCount(), 1);

	stream.end(suggestion);
	await flushPromises();
	assert.deepEqual(notices, []);
	assert.equal(usage[0]?.usage.totalTokens, 5);
	assert.ok(
		editor
			.render(80)
			.map(stripTerminalSequences)
			.some((line) => line.includes(draft)),
	);
	assert.equal(editor.getText(), "");
	assert.deepEqual(submissions, []);

	editor.handleInput("\x1b[C");
	assert.equal(editor.getText(), draft);
	assert.deepEqual(submissions, []);
});

test("cancels pending draft when model-visible custom_message advances leaf", async (t) => {
	const { sessionManager, streamSimple, editor, submissions } =
		await harness(t);
	const oldLeaf = sessionManager.getLeafId();
	t.mock.timers.tick(250);
	sessionManager.appendCustomMessageEntry(
		"test-note",
		"Model-visible note",
		true,
	);
	assert.notEqual(sessionManager.getLeafId(), oldLeaf);
	t.mock.timers.tick(251);
	await flushPromises();
	assert.equal(streamSimple.mock.callCount(), 0);
	assert.ok(
		!editor
			.render(80)
			.map(stripTerminalSequences)
			.some((line) => line.includes(draft)),
	);
	assert.equal(editor.getText(), "");
	assert.deepEqual(submissions, []);
});
