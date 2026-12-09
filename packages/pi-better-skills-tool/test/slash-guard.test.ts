import assert from "node:assert/strict";
import test from "node:test";
import type {
	InputEvent,
	MessageEndEvent,
} from "@earendil-works/pi-coding-agent";
import { createSkillCommandGuard } from "../src/mentions/slash-guard.js";

test("restores slash input byte-for-byte without changing attached images or other text", () => {
	const guard = createSkillCommandGuard();
	const original = "/skill:old  用$manual\r\n  trailing space ";
	const image = { type: "image", data: "AA==", mimeType: "image/png" } as const;
	const transform = guard.guardInput({
		type: "input",
		source: "interactive",
		text: original,
		images: [image],
	});
	assert.deepEqual(transform, { action: "transform", text: `\n${original}` });
	assert.ok(transform?.action === "transform");
	const otherText = { type: "text", text: "Other text" } as const;
	const message = {
		role: "user",
		content: [image, { type: "text", text: transform.text }, otherText],
		timestamp: 1,
	} satisfies MessageEndEvent["message"];
	assert.deepEqual(guard.restoreUserMessage({ type: "message_end", message }), {
		message: {
			...message,
			content: [image, { type: "text", text: original }, otherText],
		},
	});
	assert.equal(
		guard.restoreUserMessage({ type: "message_end", message }),
		undefined,
	);
});

test("steering can be restored ahead of a queued follow-up without losing the skill suffix", () => {
	const guard = createSkillCommandGuard();
	const followUp = "/skill:legacy";
	const steer = "/skill:legacy and $manual";
	guard.guardInput({
		type: "input",
		source: "rpc",
		text: followUp,
		streamingBehavior: "followUp",
	});
	guard.guardInput({
		type: "input",
		source: "rpc",
		text: steer,
		streamingBehavior: "steer",
	});
	const suffix =
		'\n\n<skill name="manual" location="SKILL.md">\nBody\n</skill>';
	const message = {
		role: "user",
		content: `\n${steer}${suffix}`,
		timestamp: 1,
	} as const;
	assert.deepEqual(guard.restoreUserMessage({ type: "message_end", message }), {
		message: { ...message, content: steer + suffix },
	});
	const next = { ...message, content: `\n${followUp}` };
	assert.deepEqual(
		guard.restoreUserMessage({ type: "message_end", message: next }),
		{
			message: { ...next, content: followUp },
		},
	);
});

test("session reset drops pending originals and non-slash input is untouched", () => {
	const guard = createSkillCommandGuard();
	const event = {
		type: "input",
		source: "rpc",
		text: "/skill:legacy",
	} satisfies InputEvent;
	const transform = guard.guardInput(event);
	assert.ok(transform?.action === "transform");
	guard.reset();
	assert.equal(
		guard.restoreUserMessage({
			type: "message_end",
			message: { role: "user", content: transform.text, timestamp: 1 },
		}),
		undefined,
	);
	assert.equal(guard.guardInput({ ...event, text: "$legacy" }), undefined);
});
