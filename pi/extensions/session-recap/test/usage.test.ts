import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	createEventBus,
	SessionManager,
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
	type UsageRecord,
} from "@earendil-works/pi-coding-agent";
import extension from "../index.ts";

const noUsage: AssistantMessage["usage"] = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const recapResponse: AssistantMessage = {
	role: "assistant",
	content: [
		{
			type: "text",
			text: '{"summary":"The fixture is ready.","next_action":null}',
		},
	],
	api: "openai-responses",
	provider: "fixture",
	model: "requested-model",
	responseModel: "reported-model",
	usage: { ...noUsage, input: 13, output: 5, totalTokens: 18 },
	stopReason: "stop",
	timestamp: 0,
};

function harness(t: TestContext, onUsage?: () => void) {
	const agentDir = mkdtempSync(join(tmpdir(), "recap-usage-"));
	t.after(() => rmSync(agentDir, { recursive: true, force: true }));
	writeFileSync(join(agentDir, "session-recap.json"), '{"auto":false}');
	const session = SessionManager.inMemory("/fixture");
	session.appendMessage({
		role: "user",
		content: "Prepare the fixture.",
		timestamp: 0,
	});
	session.appendMessage({
		...recapResponse,
		content: [{ type: "text", text: "Prepared." }],
		usage: noUsage,
	});
	let current = session;
	const { promise, resolve } = Promise.withResolvers<AssistantMessage>();
	const handlers = new Map<
		string,
		(event: unknown, ctx: ExtensionContext) => void
	>();
	const records: UsageRecord[] = [];
	const notices: string[] = [];
	let widgets = 0;
	let recap:
		| Parameters<ExtensionAPI["registerCommand"]>[1]["handler"]
		| undefined;
	const events = createEventBus();
	const pi = {
		events,
		on(name: string, handler: (event: unknown, ctx: ExtensionContext) => void) {
			handlers.set(name, handler);
		},
		registerCommand(
			_name: string,
			command: Parameters<ExtensionAPI["registerCommand"]>[1],
		) {
			recap = command.handler;
		},
		appendUsage(record: UsageRecord) {
			records.push(record);
			onUsage?.();
		},
	} as unknown as ExtensionAPI;

	const previousAgentDir = process.env["PI_CODING_AGENT_DIR"];
	process.env["PI_CODING_AGENT_DIR"] = agentDir;
	try {
		extension(pi);
	} finally {
		if (previousAgentDir === undefined)
			delete process.env["PI_CODING_AGENT_DIR"];
		else process.env["PI_CODING_AGENT_DIR"] = previousAgentDir;
	}

	const context = () =>
		({
			mode: "tui",
			sessionManager: current,
			model: { id: "requested-model", reasoning: false },
			modelRegistry: { streamSimple: () => ({ result: () => promise }) },
			isIdle: () => true,
			ui: {
				theme: { style: (text: string) => text },
				setStatus() {},
				setWidget(_key: string, widget: unknown) {
					if (widget) widgets++;
				},
				onTerminalInput() {
					return () => {};
				},
				notify(message: string) {
					notices.push(message);
				},
			},
		}) as unknown as ExtensionCommandContext;
	const emit = (name: string) =>
		handlers.get(name)?.({ type: name }, context());
	emit("session_start");
	t.after(() => emit("session_shutdown"));
	return {
		events,
		session,
		records,
		notices,
		emit,
		get widgets() {
			return widgets;
		},
		recap() {
			assert.ok(recap);
			return recap("", context());
		},
		switchSession() {
			current = SessionManager.inMemory("/fixture");
			emit("session_start");
		},
		complete(response = recapResponse) {
			resolve(response);
		},
	};
}

test("recap skips exchanges removed from Pi context or a Notes window", async (t) => {
	const h = harness(t);
	const [request, response] = h.session.getBranch();
	assert.ok(request && response);
	h.session.appendContextEdit(request.id, null);
	h.session.appendContextEdit(response.id, null);
	h.complete(recapResponse);
	await h.recap();
	assert.equal(h.widgets, 0);
	assert.deepEqual(h.records, []);

	h.session.appendMessage({
		role: "user",
		content: "Old window",
		timestamp: 1,
	});
	h.events.on("pi-notes-compaction:owner:v1", (request) => {
		const { projection } = request as {
			projection: (owner: { projectMessages(): [] }) => void;
		};
		projection({ projectMessages: () => [] });
	});
	await h.recap();
	assert.equal(h.widgets, 0);
	assert.deepEqual(h.records, []);
});

test("recap generation records the provider's reported model and usage", async (t) => {
	const h = harness(t);
	const pending = h.recap();
	h.complete();
	await pending;
	assert.equal(h.widgets, 1);
	assert.deepEqual(h.records, [
		{
			kind: "session-recap",
			provider: "fixture",
			model: "reported-model",
			usage: recapResponse.usage,
			note: "api: openai-responses",
		},
	]);
});

test("does not record late recap usage after shutdown", async (t) => {
	const h = harness(t);
	const pending = h.recap();
	h.emit("session_shutdown");
	h.complete();
	await pending;
	assert.deepEqual(h.records, []);
	assert.equal(h.widgets, 0);
});

test("does not charge a replacement session for an earlier recap", async (t) => {
	const h = harness(t);
	const pending = h.recap();
	h.switchSession();
	h.complete();
	await pending;
	assert.deepEqual(h.records, []);
	assert.equal(h.widgets, 0);
});

test("a canceled recap still records usage if its session is active", async (t) => {
	const h = harness(t);
	const pending = h.recap();
	h.emit("input");
	h.complete({ ...recapResponse, stopReason: "aborted" });
	await pending;
	assert.deepEqual(
		h.records.map((record) => record.usage),
		[recapResponse.usage],
	);
	assert.equal(h.widgets, 0);
});

test("a zero-usage recap is shown without recording usage", async (t) => {
	const h = harness(t);
	const pending = h.recap();
	h.complete({ ...recapResponse, usage: noUsage });
	await pending;
	assert.deepEqual(h.records, []);
	assert.equal(h.widgets, 1);
});

for (const stopReason of ["stop", "error"] as const) {
	test(`records usage for ${stopReason === "stop" ? "an invalid recap" : "a provider error"}`, async (t) => {
		const h = harness(t);
		const pending = h.recap();
		const content: AssistantMessage["content"] =
			stopReason === "stop"
				? [{ type: "text", text: "Not JSON." }]
				: recapResponse.content;
		const response = { ...recapResponse, content, stopReason };
		delete response.responseModel;
		h.complete(response);
		await pending;
		assert.deepEqual(
			h.records.map((record) => [record.model, record.usage]),
			[["requested-model", recapResponse.usage]],
		);
		assert.equal(h.widgets, 0);
		assert.deepEqual(h.notices, [
			"Could not generate a recap. Please try again.",
		]);
	});
}

test("a failing usage write does not discard a recap", async (t) => {
	const h = harness(t, () => {
		throw new Error("Usage write failed");
	});
	const pending = h.recap();
	h.complete();
	await pending;
	assert.equal(h.widgets, 1);
	assert.deepEqual(h.notices, []);
});
