import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import { GitHubError, GitHubGateway } from "../src/github.js";
import type { FailureKind } from "../src/shared/model.js";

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
const options = { cwd: ".", signal: new AbortController().signal };
const comment = {
	id: "c1",
	updatedAt: "v1",
	viewerDidAuthor: false,
	body: "feedback",
	author: null,
};
const review = {
	...comment,
	id: "r1",
	state: "APPROVED",
	comments: { totalCount: 0 },
};
const reply = {
	...comment,
	id: "a1",
	url: pr.url + "#discussion_r1",
	state: "SUBMITTED",
};

function page(nodes: unknown[], endCursor: string | null = null) {
	return { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } };
}

const openPR = {
	state: "OPEN",
	merged: false,
	headRefOid: "f".repeat(40),
	comments: page([]),
	reviews: page([]),
	reviewThreads: page([]),
};
function success(value: unknown): ExecResult {
	return {
		stdout: "HTTP/2.0 200 OK\r\n\r\n" + JSON.stringify(value),
		stderr: "",
		code: 0,
		killed: false,
		truncated: false,
	};
}

function pullRequest(value: unknown) {
	return success({ data: { repository: { pullRequest: value } } });
}

function mock(...results: ExecResult[]) {
	const commands: string[][] = [];
	const gateway = new GitHubGateway({
		async exec(command, args, execOptions) {
			assert.equal(command, "gh");
			assert.equal(execOptions?.signal, options.signal);
			assert.equal(execOptions?.cwd, options.cwd);
			commands.push(args);
			const result = results.shift();
			assert.ok(result, "Unexpected request");
			return result;
		},
	});
	return { gateway, commands };
}

test("uses the local repository for bare numbers and the issues endpoint to identify PRs", async () => {
	const { gateway, commands } = mock(
		{ ...success(null), stdout: '{"nameWithOwner":"Org/Repo"}' },
		success({ number: 5, pull_request: {} }),
	);
	assert.deepEqual(await gateway.resolve("#5", options, []), pr);
	assert.deepEqual(commands[0]?.slice(0, 2), ["repo", "view"]);
	assert.ok(commands[1]?.includes("repos/org/repo/issues/5"));
	assert.deepEqual(await gateway.resolve("org/repo#5", options, [pr]), pr);
	assert.deepEqual(await gateway.resolve(run.url, options, []), run);
	assert.equal(commands.length, 2);
});

test("enterprise targets and API calls stay on the configured host", async () => {
	const commands: string[][] = [];
	const gateway = new GitHubGateway(
		{
			async exec(_command, args) {
				commands.push(args);
				return success({ number: 5, pull_request: {} });
			},
		},
		"GIT.EXAMPLE:8443",
	);
	const target = await gateway.resolve("org/repo#5", options, []);
	assert.equal(target.url, "https://git.example:8443/org/repo/pull/5");
	assert.deepEqual(commands[0]?.slice(-2), ["--hostname", "git.example:8443"]);
	await assert.rejects(
		gateway.resolve(pr.url, options, []),
		/git.example:8443/,
	);
	assert.equal(commands.length, 1);
});

test("a PR check combines state, head, comments, reviews and threads, filtering own and duplicate feedback", async () => {
	const { gateway, commands } = mock(
		pullRequest({
			...openPR,
			comments: page([
				comment,
				{
					...comment,
					id: "summary",
					author: { __typename: "Bot", login: "chatgpt-codex-connector" },
					body: "  <!-- codex-pull-request-review-summary --> revised",
				},
				{ ...comment, id: "own", viewerDidAuthor: true },
			]),
			reviews: page([
				review,
				{ ...review, id: "draft", state: "PENDING" },
				{
					...review,
					id: "duplicate",
					state: "COMMENTED",
					comments: { totalCount: 1 },
				},
			]),
			reviewThreads: page([
				{
					id: "t1",
					isResolved: false,
					comments: page([
						reply,
						{ ...reply, id: "own", viewerDidAuthor: true },
					]),
				},
				{ id: "t2", isResolved: true, comments: page([reply], "ignored") },
			]),
		}),
	);
	const result = await gateway.pollThread(pr, options);
	assert.equal(commands.length, 1);
	const args = commands[0] ?? [];
	assert.ok(args.includes("-i") && args.includes("graphql"));
	const query = args.find((arg) => arg.startsWith("query=")) ?? "";
	for (const field of [
		"state",
		"merged",
		"headRefOid",
		"comments(first:100)",
		"reviews(first:100)",
		"reviewThreads(first:100)",
	])
		assert.ok(query.includes(field), field);
	assert.equal(result.prState, "open");
	assert.equal(result.headSha, openPR.headRefOid);
	assert.deepEqual(
		[...result.snapshot.conversation],
		[
			["c1", "v1"],
			["r1", "v1:APPROVED"],
		],
	);
	assert.deepEqual(
		[...result.snapshot.unresolved],
		[["t1", { url: reply.url, version: '[["a1","v1"]]' }]],
	);
});

test("fetches only connections with another page, including nested review replies", async () => {
	const thread = {
		id: "thread",
		isResolved: false,
		comments: page([{ ...reply, state: "PENDING" }], "nested"),
	};
	const { gateway, commands } = mock(
		pullRequest({
			...openPR,
			comments: page([comment], "more-comments"),
			reviews: page([], "more-reviews"),
			reviewThreads: page([], "more-threads"),
		}),
		pullRequest({ comments: page([{ ...comment, id: "c2" }]) }),
		pullRequest({ reviews: page([review]) }),
		pullRequest({ reviewThreads: page([thread]) }),
		success({ data: { node: { comments: page([reply]) } } }),
	);
	const result = await gateway.pollThread(pr, options);
	assert.deepEqual(
		[...result.snapshot.conversation.keys()],
		["c1", "c2", "r1"],
	);
	assert.equal(result.snapshot.unresolved.get("thread")?.url, reply.url);
	assert.equal(commands.length, 5);
	for (const cursor of [
		"more-comments",
		"more-reviews",
		"more-threads",
		"nested",
	])
		assert.ok(commands.some((args) => args.includes("cursor=" + cursor)));
	const followUp =
		commands.find((args) => args.includes("cursor=more-reviews"))?.join(" ") ??
		"";
	assert.match(followUp, /reviews\(first:100,after:\$cursor\)/);
	assert.doesNotMatch(followUp, /reviewThreads|headRefOid/);
	assert.ok(commands.some((args) => args.includes("id=thread")));
});

test("issue watches route exact bot quota notices to the UI without hiding other comments", async () => {
	const author = { __typename: "Bot", login: "chatgpt-codex-connector" };
	const body =
		"Codex usage limits have been reached for code reviews. Please check with the admins of this repo to increase the limits by adding credits. Credits must be used to enable repository wide code reviews.";
	const notice = { ...comment, author, body };
	const comments = page([
		notice,
		{ ...notice, id: "person", author: { ...author, __typename: "User" } },
		{ ...notice, id: "more", body: body + " Feedback." },
	]);
	const { gateway, commands } = mock(
		success({ data: { repository: { issue: { comments } } } }),
	);
	const result = await gateway.pollThread(
		{ ...pr, kind: "issue", url: "https://github.com/org/repo/issues/5" },
		options,
	);
	assert.deepEqual([...result.snapshot.userNotices.keys()], ["c1"]);
	assert.deepEqual(
		[...result.snapshot.conversation.keys()],
		["person", "more"],
	);
	assert.doesNotMatch(
		commands[0]?.join(" ") ?? "",
		/pullRequest|reviews|headRefOid/,
	);
});

test("a merged PR finishes without requesting extra feedback pages", async () => {
	const { gateway, commands } = mock(
		pullRequest({
			...openPR,
			state: "MERGED",
			merged: true,
			comments: page([], "unused"),
		}),
	);
	const result = await gateway.pollThread(pr, options);
	assert.equal(result.prState, "merged");
	assert.equal(commands.length, 1);
});

test("Actions uses the last HTTP block, sends weak ETags and accepts 304 even when gh exits 1", async () => {
	const proxy = "HTTP/1.1 200 Connection established\r\nETag: proxy\r\n\r\n";
	const { gateway, commands } = mock(
		{
			...success(null),
			stdout:
				proxy + 'HTTP/2 200 OK\neTaG: W/"abc"\n\n{"status":"in_progress"}',
		},
		{
			...success(null),
			code: 1,
			stderr: "gh: HTTP 304",
			stdout: proxy + "HTTP/2.0 304 Not Modified\r\n\r\n",
		},
		success({ status: "completed", conclusion: "cancelled", run_attempt: 3 }),
	);
	const first = await gateway.pollRun(run, undefined, options);
	assert.deepEqual(first, {
		kind: "run",
		completed: false,
		ci: "in_progress",
		etag: 'W/"abc"',
	});
	assert.deepEqual(await gateway.pollRun(run, first.etag, options), {
		kind: "unchanged",
	});
	assert.ok(commands[1]?.includes('If-None-Match: W/"abc"'));
	assert.deepEqual(await gateway.pollRun(run, first.etag, options), {
		kind: "run",
		completed: true,
		attempt: 3,
		conclusion: "cancelled",
	});
});

async function expectFailure(call: Promise<unknown>, kind: FailureKind) {
	await assert.rejects(call, (error: unknown) => {
		assert.ok(error instanceof GitHubError);
		assert.equal(error.failure.kind, kind);
		return true;
	});
}

test("GraphQL errors override partial data even with exit 0, and invalid cursors never commit partial snapshots", async () => {
	for (const [type, kind] of [
		["RATE_LIMITED", "rate_limit"],
		["FORBIDDEN", "access"],
		["NOT_FOUND", "access"],
		["INTERNAL", "transient"],
	] as const) {
		const response = success({
			errors: [{ type, message: "Problem" }],
			data: { repository: { pullRequest: openPR } },
		});
		await expectFailure(mock(response).gateway.pollThread(pr, options), kind);
	}
	const malformed = success({
		errors: [{ type: "INTERNAL" }],
		data: { repository: { pullRequest: openPR } },
	});
	await expectFailure(mock(malformed).gateway.pollThread(pr, options), "parse");
	const stuck = { comments: page([], "same") };
	const { gateway } = mock(
		pullRequest({ ...openPR, ...stuck }),
		pullRequest(stuck),
	);
	await expectFailure(gateway.pollThread(pr, options), "parse");
	await expectFailure(
		mock(pullRequest({ ...openPR, headRefOid: "bad" })).gateway.pollThread(
			pr,
			options,
		),
		"parse",
	);
});

test("a missing gh executable is a CLI failure whether exec returns or throws", async () => {
	for (const stderr of [
		"spawn gh ENOENT",
		"gh: command not found",
		"'gh' is not recognized as an internal or external command",
	]) {
		const { gateway } = mock({ ...success(null), stdout: "", code: 1, stderr });
		await expectFailure(gateway.resolve("5", options, []), "cli");
	}
	for (const error of [
		Object.assign(new Error("Unable to spawn gh"), { code: "ENOENT" }),
		{ code: "ENOENT" },
		new Error("spawn gh ENOENT"),
	]) {
		const gateway = new GitHubGateway({
			async exec() {
				throw error;
			},
		});
		await expectFailure(gateway.resolve("5", options, []), "cli");
	}
});

test("bare numbers need a local repository with a GitHub remote", async () => {
	for (const stderr of [
		"fatal: not a git repository (or any of the parent directories): .git",
		"none of the git remotes configured for this repository point to GitHub",
		"no git remotes found",
	]) {
		const { gateway } = mock({ ...success(null), stdout: "", code: 1, stderr });
		await expectFailure(gateway.resolve("5", options, []), "access");
	}
});

test("aborted gh requests preserve the abort reason whether exec returns or throws", async () => {
	for (const throws of [false, true]) {
		const controller = new AbortController();
		const gateway = new GitHubGateway({
			async exec() {
				controller.abort();
				if (throws) throw new Error("gh interrupted");
				return { ...success(null), killed: true, code: 143 };
			},
		});
		const { signal } = controller;
		await assert.rejects(
			gateway.resolve("5", { cwd: ".", signal }, []),
			(error: unknown) => error === signal.reason,
		);
	}
});

test("classifies gh process errors, HTTP responses and malformed run data", async () => {
	const failed = { ...success(null), code: 1, stdout: "" };
	const cases: [ExecResult, FailureKind][] = [
		[{ ...failed, killed: true, code: 143 }, "transient"],
		[{ ...failed, stderr: "unexpected EOF" }, "transient"],
		[{ ...failed, stderr: "gh: Bad credentials (HTTP 401)" }, "auth"],
		[{ ...failed, code: 4 }, "auth"],
		[
			{
				...failed,
				stdout: "HTTP/2 403 Forbidden\nX-RateLimit-Remaining: 0\n\n",
			},
			"rate_limit",
		],
		[
			{
				...failed,
				stdout: "HTTP/2 403 Forbidden\nX-RateLimit-Remaining: 40\n\n",
			},
			"access",
		],
		[{ ...failed, stdout: "HTTP/1.1 404 Not Found\r\n\r\n" }, "access"],
		[{ ...failed, stdout: "HTTP/2 410 Gone\n\n" }, "access"],
		[{ ...failed, stdout: "HTTP/2 429 Too Many Requests\n\n" }, "rate_limit"],
		[{ ...failed, stdout: "HTTP/2 503 Service Unavailable\n\n" }, "transient"],
		[{ ...success(null), stdout: "not JSON" }, "parse"],
		[success({ status: "completed", run_attempt: 0 }), "parse"],
		[success({ status: "unexpected" }), "parse"],
	];
	for (const [result, kind] of cases)
		await expectFailure(
			mock(result).gateway.pollRun(run, undefined, options),
			kind,
		);
});

test("uses Retry-After and primary rate-limit reset headers without exposing diagnostics", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 100_000 });
	for (const header of ["Retry-After: 90", "X-RateLimit-Reset: 190"]) {
		const result = {
			...success(null),
			code: 1,
			stderr: "ghp_secret\nQuota exceeded",
			stdout: `HTTP/2 403 Forbidden\r\nX-RateLimit-Remaining: 0\r\n${header}\r\n\r\n`,
		};
		const { gateway } = mock(result);
		const request = gateway.pollRun(run, undefined, options);
		await assert.rejects(request, (error: unknown) => {
			assert.ok(error instanceof GitHubError);
			assert.equal(error.failure.kind, "rate_limit");
			assert.doesNotMatch(error.failure.summary, /secret|\n/);
			assert.equal(error.failure.retryAfterMs, 90_000);
			return true;
		});
	}
});
