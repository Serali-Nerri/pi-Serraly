import assert from "node:assert/strict";
import { test } from "node:test";
import { pauseMessage } from "../src/shared/notifications.js";
import {
	parseTargetInput,
	sanitizeDiagnostic,
	type ThreadSnapshot,
	type WatchEntry,
	type WatchFailure,
} from "../src/shared/model.js";
import {
	applyDeliveryOutcome,
	applyPollFailure,
	applyPollSuccess,
	computeRetryDelayMs,
	formatStatus,
	resumeWatch,
	startWatch,
} from "../src/shared/policy.js";

const pr = {
	kind: "pr",
	repo: "org/repo",
	number: 5,
	url: "https://github.com/org/repo/pull/5",
} as const;
const run = {
	kind: "run",
	repo: "org/repo",
	number: 8,
	url: "https://github.com/org/repo/actions/runs/8",
} as const;
const transient: WatchFailure = { kind: "transient", summary: "EOF", at: 0 };
const delivery: WatchFailure = {
	kind: "delivery",
	summary: "Unavailable",
	at: 0,
};
function thread(version = "v1") {
	const snapshot: ThreadSnapshot = {
		conversation: new Map([["comment", version]]),
		userNotices: new Map(),
		unresolved: new Map(),
	};
	return { kind: "thread", snapshot, headSha: "a".repeat(40) } as const;
}
function initial(snapshot = thread()): WatchEntry {
	const entry = startWatch(pr, snapshot, 0);
	if (typeof entry === "string") assert.fail(entry);
	return entry;
}

test("targets normalize GitHub links and distinguish bare numbers from run IDs", () => {
	assert.deepEqual(
		parseTargetInput(" https://github.com/ORG/repo/actions/runs/8/?check=1 "),
		run,
	);
	assert.deepEqual(parseTargetInput("#5"), { kind: "thread", number: 5 });
	assert.deepEqual(
		parseTargetInput("ORG/Repo#5"),
		parseTargetInput(pr.url + "/files"),
	);
	for (const invalid of [
		"-1",
		"0",
		"9.1",
		"org/repo#9007199254740992",
		"https://example.com/org/repo/pull/3",
		run.url + "/jobs/4",
	])
		assert.throws(() => parseTargetInput(invalid));
});

test("diagnostics omit home paths, GitHub tokens and bearer credentials before bounding text", () => {
	const raw =
		"ghp_secret gho_secret ghu_secret ghs_secret ghr_secret github_pat_secret\nAuthorization: Bearer 123.456 /Users/example/project /home/user/tmp C:\\Users\\user\\project";
	const safe = sanitizeDiagnostic(raw);
	assert.doesNotMatch(safe, /secret|123|example|user|project|[\r\n]/i);
	assert.match(safe, /Authorization/);
	assert.equal(sanitizeDiagnostic("a".repeat(300)).length, 200);
});

test("diagnostics redact complete quoted home paths and HTTP credentials", () => {
	for (const path of [
		"/root/.config/gh/hosts.yml",
		'"/Users/example user/.config/gh/hosts.yml"',
		"'/home/example user/token'",
		'"C:\\Users\\example user\\AppData\\file"',
		"'C:/Users/example user/AppData/file'",
	]) {
		assert.equal(
			sanitizeDiagnostic("open " + path + " failed"),
			"open [home] failed",
		);
	}
	assert.equal(
		sanitizeDiagnostic("Basic YWJjZA==\nAuthorization: token private-value"),
		"Basic [redacted] Authorization: token [redacted]",
	);
});

test("backoff stops after five consecutive failed polls and resets after recovery", () => {
	let state = initial();
	for (const [index, delay] of [60_000, 120_000, 240_000, 300_000].entries()) {
		const at = index * 300_000;
		state = applyPollFailure(state, { ...transient, at }, 0);
		assert.equal(state.phase.status, "retrying");
		assert.equal(state.phase.nextCheckAt, at + delay);
	}
	assert.match(formatStatus(state), /transient.*EOF/);
	assert.equal(applyPollFailure(state, transient, 0).phase.status, "paused");
	const changed = applyPollSuccess(state, thread("v2"), 1_000_000);
	assert.match(changed.pending?.agentMessage ?? "", /1 conversation/);
	assert.equal(changed.phase.status, "watching");
	const sent = applyDeliveryOutcome(changed, undefined, 1_000_000);
	assert.ok(sent);
	assert.equal(
		applyPollSuccess(sent, thread("v2"), 1_060_000).pending,
		undefined,
	);
	const retry = applyPollFailure(sent, transient, 0);
	assert.equal(retry.phase.status, "retrying");
	assert.equal(retry.phase.attempt, 1);
});

test("honors bounded rate limits and applies jitter without exceeding the polling cap", () => {
	const limit = {
		...transient,
		kind: "rate_limit" as const,
		retryAfterMs: 180_000,
	};
	assert.equal(computeRetryDelayMs(limit, 1, 0.5), 180_000);
	assert.equal(
		computeRetryDelayMs({ ...limit, retryAfterMs: 720_000 }, 1, 0),
		600_000,
	);
	assert.equal(computeRetryDelayMs(transient, 1, 0.5), 63_000);
	assert.equal(computeRetryDelayMs(transient, 4, 1), 300_000);
	const mixed = applyPollFailure(
		applyPollFailure(initial(), transient, 0),
		limit,
		0,
	);
	assert.equal(mixed.phase.status, "retrying");
	assert.equal(mixed.phase.attempt, 2);
});

test("missing CLI, auth and access pause immediately, parsing retries once, and each cause has specific guidance", () => {
	for (const [kind, message] of [
		[
			"cli",
			/GitHub CLI \(gh\) is unavailable\. Install gh or add it to PATH\./,
		],
		["auth", /gh auth status/],
		["access", /repository permissions/],
		["parse", /Unexpected GitHub response/],
		["rate_limit", /limit to reset/],
		["transient", /connectivity/],
		["delivery", /still pending/],
	] as const) {
		const failure = { kind, summary: "Failed", at: 0 };
		const notice = pauseMessage(pr, failure);
		assert.match(notice, message);
		if (kind !== "auth") assert.doesNotMatch(notice, /gh auth/);
		if (kind === "cli" || kind === "auth" || kind === "access")
			assert.equal(
				applyPollFailure(initial(), failure, 0).phase.status,
				"paused",
			);
		if (kind === "parse") {
			const retry = applyPollFailure(initial(), failure, 0);
			assert.equal(retry.phase.status, "retrying");
			assert.equal(applyPollFailure(retry, failure, 0).phase.status, "paused");
		}
	}
});

test("PRs surface existing unresolved threads once, ignore resolution, and report reopening", () => {
	const first = thread();
	first.snapshot.unresolved.set("t", {
		version: "1",
		url: pr.url + "#discussion_r1",
	});
	const fresh = initial(first);
	assert.deepEqual(fresh.phase, { status: "watching", nextCheckAt: 420_000 });
	const notice = applyPollSuccess(fresh, first, 420_000);
	assert.match(notice.pending?.agentMessage ?? "", /discussion_r1/);
	assert.doesNotMatch(
		notice.pending?.agentMessage ?? "",
		/conversation|PR head:/,
	);
	const sent = applyDeliveryOutcome(notice, undefined, 420_000);
	assert.ok(sent);
	assert.equal(applyPollSuccess(sent, first, 480_000).pending, undefined);
	const resolved = applyPollSuccess(sent, thread(), 540_000);
	assert.equal(resolved.pending, undefined);
	assert.ok(applyPollSuccess(resolved, first, 600_000).pending);
});

test("quota notices are UI-only, distinct from changed feedback", () => {
	const snapshot = thread();
	snapshot.snapshot.userNotices.set("quota", "v1");
	const warning = applyPollSuccess(initial(), snapshot, 1);
	assert.equal(warning.pending?.agentMessage, undefined);
	assert.equal(warning.pending?.uiWarnings.length, 1);
	const sent = applyDeliveryOutcome(warning, undefined, 1);
	assert.ok(sent);
	assert.equal(applyPollSuccess(sent, snapshot, 2).pending, undefined);
	const combined = thread("edited");
	combined.snapshot.userNotices.set("quota", "v2");
	const notice = applyPollSuccess(sent, combined, 3);
	assert.match(notice.pending?.agentMessage ?? "", /1 conversation/);
	assert.equal(notice.pending?.uiWarnings.length, 1);
});

test("failed delivery retains the old head and exact notice through retries, pause and one-minute resume", () => {
	const fresh = initial();
	const updated = { ...thread(), headSha: "b".repeat(40) };
	let entry = applyPollSuccess(fresh, updated, 1);
	const message = entry.pending?.agentMessage ?? "";
	assert.match(message, /PR head:/);
	for (const delay of [15_000, 30_000, 60_000]) {
		const retry = applyDeliveryOutcome(entry, delivery, 0);
		assert.ok(retry);
		assert.equal(retry.phase.status, "retrying");
		assert.equal(retry.phase.nextCheckAt, delay);
		entry = retry;
	}
	const paused = applyDeliveryOutcome(entry, delivery, 0);
	assert.ok(paused);
	assert.equal(paused.phase.status, "paused");
	const resumed = resumeWatch(paused, 100);
	assert.deepEqual(resumed.phase, { status: "watching", nextCheckAt: 60_100 });
	assert.equal(resumed.pending?.agentMessage, message);
	assert.deepEqual(resumed.baseline, fresh.baseline);
	const sent = applyDeliveryOutcome(resumed, undefined, 60_100);
	assert.ok(sent);
	assert.equal(applyPollSuccess(sent, updated, 120_100).pending, undefined);
});

test("PR and run completion stop only on successful delivery; unchanged runs retain their ETag", () => {
	const active = startWatch(
		run,
		{ kind: "run", completed: false, etag: "tag" },
		0,
	);
	if (typeof active === "string") assert.fail(active);
	const unchanged = applyPollSuccess(active, { kind: "unchanged" }, 60_000);
	assert.deepEqual(unchanged.baseline, { kind: "run", etag: "tag" });
	const completion = {
		kind: "run",
		completed: true,
		attempt: 2,
		conclusion: "success",
	} as const;
	const merged = { ...thread(), prState: "merged" as const };
	const completedRun = startWatch(run, completion, 0);
	const mergedPR = startWatch(pr, merged, 0);
	assert.ok(typeof completedRun === "string");
	assert.ok(typeof mergedPR === "string");
	assert.match(completedRun, /No watch started.*success/);
	assert.match(mergedPR, /No watch started.*merged/);
	for (const closed of [
		applyPollSuccess(unchanged, completion, 1),
		applyPollSuccess(initial(), merged, 1),
		applyPollSuccess(initial(), { ...thread(), prState: "closed" }, 1),
	]) {
		assert.equal(closed.pending?.terminal, true);
		const retry = applyDeliveryOutcome(closed, delivery, 1);
		assert.ok(retry);
		assert.deepEqual(retry.pending, closed.pending);
		assert.equal(applyDeliveryOutcome(retry, undefined, 2), undefined);
	}
});
