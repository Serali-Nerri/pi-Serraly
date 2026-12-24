import {
	INSTRUCTIONS,
	RETIRE,
	RENEW_AFTER_MS,
	persistentDeadline,
} from "../persistent/mode.ts";
import { randomUUID } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	CODEX_CONTEXT_BRIEFING_TYPE,
	CODEX_CURRENT_TIME_REMINDER_TYPE,
} from "@howaboua/pi-codex-wire/developer-history";
import { persistentSelected } from "./selection.ts";

const OWNER = "codex-persistent";
function briefingKey(message: AgentMessage): string | undefined {
	if (
		message.role !== "custom" ||
		message.customType !== CODEX_CONTEXT_BRIEFING_TYPE
	)
		return;
	const data = message.details;
	if (
		data &&
		typeof data === "object" &&
		"owner" in data &&
		data.owner === OWNER &&
		"key" in data &&
		typeof data.key === "string"
	)
		return data.key;
}

function recordClock(
	pi: ExtensionAPI,
	messages: readonly AgentMessage[],
	now: number,
) {
	const last = messages.findLast(
		(message) =>
			message.role === "custom" &&
			message.customType === CODEX_CURRENT_TIME_REMINDER_TYPE,
	);
	const data = last?.role === "custom" ? last.details : undefined;
	// Pi displays UTC minutes. An identical minute carries no new information.
	if (
		data &&
		typeof data === "object" &&
		"time" in data &&
		typeof data.time === "number" &&
		Math.floor(data.time / 60_000) === Math.floor(now / 60_000)
	)
		return;
	pi.appendEntry(CODEX_CURRENT_TIME_REMINDER_TYPE, {
		protocol: 1,
		id: randomUUID(),
		time: now,
	});
}

/** Adds the instructions, the budget and the time where the conversation stands. */
export function createPersistentContext(
	pi: ExtensionAPI,
	/** Undefined: another extension owns Persistent. */
	supports: (ctx: ExtensionContext) => boolean | undefined,
) {
	let started: number | undefined;
	// Steers, automatic retries and context-window handoffs retain the current budget.
	pi.on("before_agent_start", (event) => {
		if (event.messageType === "user") started = Date.now();
	});
	function append(key: string, content: string) {
		pi.appendEntry(CODEX_CONTEXT_BRIEFING_TYPE, {
			protocol: 1,
			id: randomUUID(),
			owner: OWNER,
			key,
			content,
		});
	}
	return async (ctx: ExtensionContext, messages: readonly AgentMessage[]) => {
		const last = messages.findLast(
			(message) => briefingKey(message) !== undefined,
		);
		const supported = supports(ctx);
		if (supported === undefined) return;
		const active = supported && persistentSelected(ctx);
		if (!active) {
			if (last && briefingKey(last) !== "off") append("off", RETIRE);
			return;
		}
		const now = Date.now();
		if (started === undefined || now - started >= RENEW_AFTER_MS) started = now;
		// The visible slice may keep a recent deadline but drop the original policy.
		const mode = messages.findLast((message) => {
			const key = briefingKey(message);
			return key === "on" || key === "off";
		});
		const restore = !mode || briefingKey(mode) === "off";
		if (restore) append("on", INSTRUCTIONS);
		const budgetKey = `deadline:${started}`;
		if (restore || !last || briefingKey(last) !== budgetKey) {
			append(budgetKey, persistentDeadline(started));
		}
		recordClock(pi, messages, now);
	};
}
