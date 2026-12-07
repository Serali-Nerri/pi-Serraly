import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	SessionManager,
	type ExtensionAPI,
	type ExtensionCommandContext,
	type UsageRecord,
} from "@earendil-works/pi-coding-agent";
import type { UiConfig } from "../src/config.js";
import { registerSessionTitle } from "../src/session-title.js";

const config: UiConfig = {
	useSummaryTitlesAsThinkingTitle: true,
	previewLines: 3,
	animationIntervalMs: 90,
	stickyUserMessage: true,
	autoSessionName: true,
	sessionNameModel: null,
};

const noUsage: AssistantMessage["usage"] = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const named: AssistantMessage = {
	role: "assistant",
	content: [{ type: "text", text: "Explain usage accounting" }],
	api: "openai-responses",
	provider: "fixture",
	model: "requested-model",
	responseModel: "reported-model",
	usage: { ...noUsage, input: 7, output: 2, totalTokens: 9 },
	stopReason: "stop",
	timestamp: 0,
};

function harness(t: TestContext, onUsage?: () => void) {
	const session = SessionManager.inMemory("/fixture");
	session.appendMessage({
		role: "user",
		content: "How does this work?",
		timestamp: 0,
	});
	let current = session;
	const { promise, resolve } = Promise.withResolvers<AssistantMessage>();
	const handlers = new Map<string, () => void>();
	const records: UsageRecord[] = [];
	const notices: string[] = [];
	let rename:
		| Parameters<ExtensionAPI["registerCommand"]>[1]["handler"]
		| undefined;
	const pi = {
		on(name: string, handler: () => void) {
			handlers.set(name, handler);
		},
		registerCommand(
			_name: string,
			command: Parameters<ExtensionAPI["registerCommand"]>[1],
		) {
			rename = command.handler;
		},
		setSessionName(name: string) {
			current.appendSessionInfo(name);
		},
		appendEntry(type: string, data: unknown) {
			current.appendCustomEntry(type, data);
		},
		appendUsage(record: UsageRecord) {
			records.push(record);
			onUsage?.();
		},
	} as unknown as ExtensionAPI;
	const titles = registerSessionTitle(pi);
	t.after(() => titles.stop());
	const context = () =>
		({
			hasUI: true,
			mode: "tui",
			sessionManager: current,
			model: { id: "requested-model", reasoning: false, maxTokens: 256 },
			modelRegistry: { streamSimple: () => ({ result: () => promise }) },
			ui: { notify: (message: string) => notices.push(message) },
		}) as unknown as ExtensionCommandContext;
	titles.start(context(), () => config);
	return {
		session,
		records,
		notices,
		shutdown() {
			handlers.get("session_shutdown")?.();
		},
		switchSession() {
			current = SessionManager.inMemory("/fixture");
			titles.start(context(), () => config);
		},
		rename(name: string) {
			assert.ok(rename);
			return rename(name, context());
		},
		async complete(response = named) {
			resolve(response);
			await setImmediate();
		},
	};
}

test("successful automatic naming records the provider's reported model and usage", async (t) => {
	const h = harness(t);
	await h.complete();
	assert.equal(h.session.getSessionName(), "Explain usage accounting");
	assert.deepEqual(h.records, [
		{
			kind: "session-title",
			provider: "fixture",
			model: "reported-model",
			usage: named.usage,
			note: "api: openai-responses",
		},
	]);
});

test("manual renaming keeps the name but records a response that arrives after cancellation", async (t) => {
	const h = harness(t);
	await h.rename("My title");
	await h.complete({ ...named, stopReason: "aborted" });
	assert.equal(h.session.getSessionName(), "My title");
	assert.deepEqual(
		h.records.map((record) => record.usage),
		[named.usage],
	);
});

test("a response after timeout records spent tokens without replacing the fallback", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const h = harness(t);
	t.mock.timers.tick(20_000);
	await setImmediate();
	assert.match(h.notices[0] ?? "", /timed out/);
	await h.complete();
	assert.equal(h.session.getSessionName(), "How does this work");
	assert.deepEqual(
		h.records.map((record) => record.usage),
		[named.usage],
	);
});

for (const transition of ["shutdown", "switchSession"] as const) {
	test(`does not attribute late title usage after ${transition === "shutdown" ? "shutdown" : "session replacement"}`, async (t) => {
		const h = harness(t);
		h[transition]();
		await h.complete();
		assert.deepEqual(h.records, []);
	});
}

test("a zero-usage naming response still saves the title without recording usage", async (t) => {
	const h = harness(t);
	await h.complete({ ...named, usage: noUsage });
	assert.equal(h.session.getSessionName(), "Explain usage accounting");
	assert.deepEqual(h.records, []);
});

for (const stopReason of ["stop", "error"] as const) {
	test(`records costs even when naming returns ${stopReason === "stop" ? "no title" : "an error"}`, async (t) => {
		const h = harness(t);
		const usage = { ...noUsage, cost: { ...noUsage.cost, total: 0.001 } };
		await h.complete({ ...named, content: [], stopReason, usage });
		assert.equal(h.session.getSessionName(), "How does this work");
		assert.deepEqual(
			h.records.map((record) => record.usage),
			[usage],
		);
	});
}

test("a failing usage write does not break title generation", async (t) => {
	const h = harness(t, () => {
		throw new Error("Usage write failed");
	});
	await h.complete();
	assert.equal(h.session.getSessionName(), "Explain usage accounting");
	assert.deepEqual(h.notices, []);
});
