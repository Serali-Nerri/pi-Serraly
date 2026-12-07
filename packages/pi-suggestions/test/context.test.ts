import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	createEventBus,
	SessionManager,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { conversationSnapshot } from "../src/context.js";

const assistant: AssistantMessage = {
	role: "assistant",
	api: "openai-codex-responses",
	provider: "openai-codex",
	model: "fixture",
	content: [{ type: "text", text: "Earlier valid assistant" }],
	timestamp: 2,
	stopReason: "stop",
	usage: {
		input: 0,
		output: 0,
		totalTokens: 0,
		cacheRead: 0,
		cacheWrite: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
};

function snapshotWithLatestContent(content: unknown) {
	const sessionManager = SessionManager.inMemory("/suggestions-fixture");
	sessionManager.appendMessage({
		role: "user",
		content: "User question",
		timestamp: 1,
	});
	sessionManager.appendMessage(assistant);
	// A persisted session can contain values a typed producer could not append.
	sessionManager.appendMessage({
		...assistant,
		content: content as AssistantMessage["content"],
		timestamp: 3,
	});
	const pi = { events: createEventBus() } as unknown as ExtensionAPI;
	const ctx = { sessionManager } as unknown as ExtensionContext;
	return conversationSnapshot(pi, ctx);
}

test("malformed latest assistant content does not make the conversation ready", () => {
	for (const content of [
		"bad assistant",
		[null],
		[{ type: "text", text: 23 }],
	]) {
		const snapshot = snapshotWithLatestContent(content);
		assert.equal(snapshot.ready, false);
		assert.deepEqual(
			snapshot.turns.map((turn) => turn.text),
			["User question", "Earlier valid assistant"],
		);
	}
});

test("only valid text blocks from the latest assistant turn enter the projection", () => {
	const snapshot = snapshotWithLatestContent([
		null,
		{ type: "text", text: 23 },
		{ type: "text", text: "valid block" },
	]);
	assert.equal(snapshot.ready, true);
	const latest = snapshot.turns.at(-1);
	assert.equal(latest?.role, "assistant");
	assert.equal(latest.text, "valid block");
});
