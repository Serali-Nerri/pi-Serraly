import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
	createAgentSession,
	createEventBus,
	DefaultResourceLoader,
	type ExecOptions,
	type ExecResult,
	type ExtensionAPI,
	type ExtensionFactory,
	type ExtensionToolContext,
	ModelRuntime,
	SessionManager,
	SettingsManager,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { CodeModeExtensionToolProvider } from "@thelya/pi-codex-conversion/code-mode";
import type { CodexDeveloperMessageRequest } from "@thelya/pi-codex-conversion/developer-messages";
import githubWatch from "../index.js";
import { GitHubError, type GitHubGateway } from "../src/github.js";
import { WatchManager } from "../src/manager.js";

const minute = 60_000;
const pr = {
	kind: "pr",
	repo: "org/repo",
	number: 5,
	url: "https://github.com/org/repo/pull/5",
} as const;
const runUrl = "https://github.com/org/repo/actions/runs/8";
const messageChannel =
	"@howaboua/pi-codex-conversion.developer-custom-message/v1";

function uiContext(cwd = ".") {
	const statuses: (string | undefined)[] = [];
	const notifications: string[] = [];
	const ctx = {
		cwd,
		hasUI: true,
		ui: {
			setStatus(key: string, value?: string) {
				assert.equal(key, "github-watch");
				statuses.push(value);
			},
			notify(message: string) {
				notifications.push(message);
			},
		},
	} as unknown as ExtensionToolContext;
	return { ctx, statuses, notifications };
}

function clock(t: TestContext) {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
	return async (ms: number) => {
		t.mock.timers.tick(ms);
		await setImmediate();
	};
}

function session() {
	const messages: string[] = [];
	const pi = {
		events: createEventBus(),
		sendUserMessage(content, options) {
			assert.deepEqual(options, { deliverAs: "followUp" });
			assert.ok(typeof content === "string");
			messages.push(content);
		},
	} satisfies Pick<ExtensionAPI, "events" | "sendUserMessage">;
	return { pi, messages };
}

function thread(version = "v1") {
	return {
		kind: "thread" as const,
		snapshot: {
			conversation: new Map([["first", version]]),
			userNotices: new Map<string, string>(),
			unresolved: new Map<string, { version: string; url: string }>(),
		},
	};
}

function prWatcher(pollThread: GitHubGateway["pollThread"]) {
	const { pi, messages } = session();
	const manager = new WatchManager(pi, {
		async resolve() {
			return pr;
		},
		async pollRun() {
			assert.fail("Unexpected run poll");
		},
		pollThread,
	});
	return { manager, pi, messages, ...uiContext() };
}

test("only one request per target runs at a time and cancellation drops late feedback", async (t) => {
	const advance = clock(t);
	const pending = Promise.withResolvers<ReturnType<typeof thread>>();
	const requests: AbortSignal[] = [];
	const { manager, ctx, messages, statuses } = prWatcher(
		async (_target, options) => {
			requests.push(options.signal);
			return requests.length === 1 ? thread() : pending.promise;
		},
	);
	await manager.change("watch", pr.url, ctx);
	assert.match(await manager.change("watch", pr.url, ctx), /already watching/);
	await advance(7 * minute);
	await advance(10 * minute);
	assert.equal(requests.length, 2);
	await manager.change("cancel", pr.url, ctx);
	assert.equal(requests[1]?.aborted, true);
	pending.resolve(thread("v2"));
	await advance(10 * minute);
	assert.deepEqual(messages, []);
	assert.equal(statuses.at(-1), undefined);
	assert.equal(manager.status(), "No active watches.");
});

test("temporary failures retry quietly, report the new feedback once and restore the footer", async (t) => {
	const advance = clock(t);
	let checks = 0;
	const { manager, ctx, messages, notifications, statuses } = prWatcher(
		async () => {
			checks++;
			if (checks === 2)
				throw new GitHubError({
					kind: "transient",
					summary: "EOF",
					at: Date.now(),
				});
			return thread(checks === 1 ? "v1" : "v2");
		},
	);
	await manager.change("watch", pr.url, ctx);
	assert.match(statuses.at(-1) ?? "", /1 watching/);
	await advance(7 * minute);
	assert.match(manager.status(), /retrying.*EOF/);
	assert.match(statuses.at(-1) ?? "", /1 retrying/);
	assert.deepEqual(messages, []);
	assert.deepEqual(notifications, []);
	await advance(66_000);
	assert.match(messages[0] ?? "", /1 conversation/);
	assert.match(statuses.at(-1) ?? "", /1 watching/);
	await advance(minute);
	assert.equal(messages.length, 1);
	manager.reset();
});

test("access failure pauses once and manual resume waits one minute without fetching a new baseline", async (t) => {
	const advance = clock(t);
	let polls = 0;
	const { manager, ctx, messages, notifications, statuses } = prWatcher(
		async () => {
			polls++;
			if (polls === 2)
				throw new GitHubError({
					kind: "access",
					summary: "HTTP 404",
					at: Date.now(),
				});
			return thread(polls === 1 ? "v1" : "v2");
		},
	);
	await manager.change("watch", pr.url, ctx);
	await advance(7 * minute);
	await advance(20 * minute);
	assert.match(statuses.at(-1) ?? "", /1 paused/);
	assert.deepEqual(messages, notifications);
	assert.equal(messages.length, 1);
	assert.match(messages[0] ?? "", /permissions.*404/);
	assert.doesNotMatch(messages[0] ?? "", /gh auth/);
	assert.match(await manager.change("watch", pr.url, ctx), /resumed/);
	await advance(minute - 1);
	assert.equal(polls, 2);
	await advance(1);
	assert.equal(polls, 3);
	assert.match(messages[1] ?? "", /1 conversation/);
	manager.reset();
});

test("delivery failures retry only the pending update and never recursively send a pause message", async (t) => {
	const advance = clock(t);
	let polls = 0;
	const { manager, pi, ctx, messages, notifications } = prWatcher(async () => {
		polls++;
		return polls === 1 ? thread() : { ...thread(), prState: "merged" };
	});
	const attempts: string[] = [];
	let available = false;
	pi.events.on(messageChannel, (data) => {
		const request = data as CodexDeveloperMessageRequest;
		attempts.push(request.content);
		request.outcome = available
			? { ok: true }
			: { ok: false, reason: "delivery", error: "queue full" };
	});
	await manager.change("watch", pr.url, ctx);
	await advance(7 * minute);
	assert.match(manager.status(), /retrying.*delivery pending/);
	assert.equal(attempts.length, 1);
	for (const delay of [15_000, 30_000, 60_000]) await advance(delay);
	assert.match(manager.status(), /paused.*delivery pending/);
	await advance(10 * minute);
	assert.equal(attempts.length, 4);
	assert.equal(notifications.length, 1);
	assert.match(notifications[0] ?? "", /still pending/);
	assert.deepEqual(messages, []);
	available = true;
	await manager.change("watch", pr.url, ctx);
	await advance(minute);
	assert.equal(attempts.length, 5);
	assert.equal(new Set(attempts).size, 1);
	assert.match(attempts[0] ?? "", /PR merged/);
	assert.equal(polls, 2);
	assert.equal(manager.status(), "No active watches.");
});

test("a bot quota notice goes to the current UI once, even if feedback delivery retries", async (t) => {
	const advance = clock(t);
	let polls = 0;
	const { manager, pi, ctx, notifications, messages } = prWatcher(async () => {
		polls++;
		if (polls === 1) return thread();
		const result = thread("v2");
		result.snapshot.userNotices.set("quota", "v1");
		return result;
	});
	let first = true;
	pi.events.on(messageChannel, (data) => {
		const request = data as CodexDeveloperMessageRequest;
		request.outcome = {
			ok: false,
			reason: first ? "delivery" : "unavailable",
			error: "not ready",
		};
		first = false;
	});
	await manager.change("watch", pr.url, ctx);
	const current = uiContext("other");
	manager.setContext(current.ctx);
	await advance(7 * minute);
	assert.deepEqual(notifications, []);
	assert.match(current.notifications[0] ?? "", /usage limit/);
	assert.equal(messages.length, 0);
	await advance(15_000);
	await advance(minute);
	assert.equal(current.notifications.length, 1);
	assert.equal(messages.length, 1);
	assert.doesNotMatch(messages[0] ?? "", /usage limit/);
	manager.reset();
});

test("headless sessions skip UI-only notices and tolerate native delivery failure", async (t) => {
	const advance = clock(t);
	let polls = 0;
	const { manager, pi, ctx, notifications, statuses } = prWatcher(async () => {
		polls++;
		const result = thread(polls < 3 ? "v1" : "v2");
		if (polls >= 2) result.snapshot.userNotices.set("quota", "v1");
		return result;
	});
	let deliveries = 0;
	pi.sendUserMessage = () => {
		deliveries++;
		if (deliveries === 1) throw new Error("native queue full");
	};
	await manager.change("watch", pr.url, { ...ctx, hasUI: false });
	await advance(7 * minute);
	assert.equal(deliveries, 0);
	await advance(minute);
	assert.match(manager.status(), /delivery pending.*native queue full/);
	await advance(15_000);
	assert.match(manager.status(), /watching/);
	assert.equal(deliveries, 2);
	assert.equal(polls, 3);
	assert.deepEqual(notifications, []);
	assert.deepEqual(statuses, []);
	manager.reset();
});

function runResponse(status: string): ExecResult {
	const value = { status, conclusion: "success", run_attempt: 2 };
	return {
		code: 0,
		killed: false,
		truncated: false,
		stderr: "",
		stdout: "HTTP/2 200 OK\r\nETag: tag\r\n\r\n" + JSON.stringify(value),
	};
}

async function extension(exec: ExtensionAPI["exec"]) {
	const { pi, messages } = session();
	const tools: ToolDefinition[] = [];
	type Handler = (event: unknown, ctx: ExtensionToolContext) => void;
	const hooks = new Map<string, Handler[]>();
	await githubWatch({
		...pi,
		exec,
		registerTool(tool: ToolDefinition) {
			tools.push(tool);
		},
		on(name: string, handler: Handler) {
			const list = hooks.get(name) ?? [];
			list.push(handler);
			hooks.set(name, list);
		},
	} as unknown as ExtensionAPI);
	const tool = tools.find((item) => item.name === "github_watch");
	assert.ok(tool);
	return {
		messages,
		events: pi.events,
		fire: (name: string, ctx: ExtensionToolContext) => {
			for (const handler of hooks.get(name) ?? []) handler({ type: name }, ctx);
		},
		call: async (ctx: ExtensionToolContext, args: Record<string, string>) => {
			const result = await tool.execute(
				"watch",
				args,
				undefined,
				undefined,
				ctx,
			);
			const first = result.content[0];
			assert.ok(first?.type === "text");
			return first.text;
		},
	};
}

test("tool discovery and Code Mode registration follow the session lifetime", async () => {
	const { ctx } = uiContext();
	const { call, fire, events } = await extension(async () =>
		runResponse("completed"),
	);
	const nested = () => {
		const providers: CodeModeExtensionToolProvider[] = [];
		events.emit("@howaboua/pi-codex-conversion.extension-code-mode-tools/v1", {
			context: ctx,
			refreshGates: true,
			add(provider: CodeModeExtensionToolProvider, active: boolean) {
				if (active) providers.push(provider);
			},
		});
		return providers.flatMap((provider) => provider(ctx));
	};
	assert.match(await call(ctx, {}), /watch, status, cancel/);
	await assert.rejects(call(ctx, { action: "help" }), /Invalid arguments/);
	await assert.rejects(call(ctx, { thread: "1" }), /Specify watch or cancel/);
	await assert.rejects(call(ctx, { action: "watch" }), /thread required/);
	assert.match(
		await call(ctx, { action: "watch", thread: runUrl }),
		/No watch started.*success/,
	);
	assert.match(await call(ctx, { action: "status" }), /No active/);
	assert.equal(nested()[0]?.topLevelName, "github_watch");
	assert.equal(nested()[0]?.discovery, "empty");
	assert.equal(nested()[0]?.deferLoading, false);
	fire("session_shutdown", ctx);
	assert.deepEqual(nested(), []);
});

test("compaction and tree navigation keep the run and replace the active context before delivery", async (t) => {
	const advance = clock(t);
	const requests: { args: string[]; cwd?: string }[] = [];
	const { call, fire, events, messages } = await extension(
		async (_command, args, options) => {
			requests.push({ args, ...(options?.cwd ? { cwd: options.cwd } : {}) });
			return runResponse(requests.length === 1 ? "in_progress" : "completed");
		},
	);
	const start = uiContext("first");
	const compact = uiContext("second");
	const tree = uiContext("third");
	fire("session_start", start.ctx);
	const sent: CodexDeveloperMessageRequest[] = [];
	events.on(messageChannel, (data) => {
		const request = data as CodexDeveloperMessageRequest;
		request.outcome = { ok: true };
		sent.push(request);
	});
	await call(start.ctx, { action: "watch", thread: runUrl });
	fire("session_compact", compact.ctx);
	assert.match(compact.statuses.at(-1) ?? "", /watching/);
	fire("session_tree", tree.ctx);
	assert.match(tree.statuses.at(-1) ?? "", /watching/);
	await advance(minute);
	assert.equal(requests[1]?.cwd, "third");
	assert.ok(requests[1]?.args.includes("If-None-Match: tag"));
	assert.equal(sent.length, 1);
	assert.match(sent[0]?.content ?? "", /success \(attempt 2\)/);
	assert.equal(sent[0]?.message?.customType, "github-watch");
	assert.deepEqual(sent[0]?.options, {
		deliverAs: "followUp",
		triggerTurn: true,
	});
	assert.deepEqual(messages, []);
	assert.equal(tree.statuses.at(-1), undefined);
	assert.equal(
		await call(tree.ctx, { action: "status" }),
		"No active watches.",
	);
	fire("session_shutdown", tree.ctx);
});

async function releasedWatch(
	t: TestContext,
	{
		beforeWatch,
		afterWatch,
	}: { beforeWatch?: ExtensionFactory; afterWatch?: ExtensionFactory },
) {
	const cwd = mkdtempSync(join(tmpdir(), "github-watch-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const agentDir = join(cwd, "agent");
	const settingsManager = SettingsManager.inMemory({
		compaction: { keepRecentTokens: 1 },
	});
	const sessionManager = SessionManager.inMemory(cwd);
	for (const content of ["first", "last"])
		sessionManager.appendMessage({
			role: "user",
			content,
			timestamp: Date.now(),
		});
	const leaf = sessionManager.getLeafId();
	assert.ok(leaf);
	const messages: string[] = [];
	const errors: unknown[] = [];
	let polls = 0;
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		noExtensions: true,
		noContextFiles: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		extensionFactories: [
			...(beforeWatch ? [beforeWatch] : []),
			async (pi) => {
				await githubWatch({
					...pi,
					async exec() {
						return runResponse(++polls === 1 ? "queued" : "completed");
					},
				});
				pi.on("session_before_compact", ({ preparation }) => {
					const { firstKeptEntryId, tokensBefore } = preparation;
					return {
						compaction: {
							summary: "Offline summary",
							firstKeptEntryId,
							tokensBefore,
						},
					};
				});
				pi.on("input", ({ text }) => {
					messages.push(text);
					return { action: "handled" };
				});
			},
			...(afterWatch ? [afterWatch] : []),
		],
	});
	await resourceLoader.reload();
	const modelRuntime = await ModelRuntime.create({
		authPath: join(agentDir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	const model = modelRuntime.getModels()[0];
	assert.ok(model);
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		model,
		modelRuntime,
		resourceLoader,
		settingsManager,
		sessionManager,
	});
	t.after(() => session.dispose());
	await session.bindExtensions({ onError: (error) => errors.push(error) });
	const runner = session.extensionRunner;
	const watch = runner.getToolDefinition("github_watch");
	assert.ok(watch);
	const advance = clock(t);
	const call = async (args: Record<string, string>) => {
		const result = await watch.execute(
			"watch",
			args,
			undefined,
			undefined,
			runner.createToolContext("watch", undefined),
		);
		const first = result.content[0];
		assert.ok(first?.type === "text");
		return first.text;
	};
	await call({ action: "watch", thread: runUrl });
	return {
		session,
		leaf,
		advance,
		expectDeliveryAfter: async (delay: number) => {
			assert.deepEqual(errors, []);
			assert.deepEqual(messages, []);
			assert.match(await call({ action: "status" }), /delivery pending/);
			await advance(delay);
			assert.equal(messages.length, 1);
			assert.equal(await call({ action: "status" }), "No active watches.");
			await advance(minute);
			assert.deepEqual(errors, []);
			assert.equal(messages.length, 1);
			assert.match(messages[0] ?? "", /GitHub Actions: .*success/);
			assert.equal(polls, 2);
		},
	};
}

test(
	"released Pi accepts a native follow-up after manual compaction finishes",
	{ timeout: 10_000 },
	async (t) => {
		const { session, advance, expectDeliveryAfter } = await releasedWatch(t, {
			afterWatch(pi) {
				pi.on("session_before_compact", () => advance(minute));
			},
		});
		await session.compact();
		await expectDeliveryAfter(1);
	},
);

test(
	"released Pi retains a run completed in an earlier session_before_tree handler",
	{ timeout: 10_000 },
	async (t) => {
		const { session, leaf, advance, expectDeliveryAfter } = await releasedWatch(
			t,
			{
				beforeWatch(pi) {
					pi.on("session_before_tree", async () => {
						await advance(minute);
						return { summary: { summary: "Offline branch summary" } };
					});
				},
			},
		);
		const result = await session.navigateTree(leaf, { summarize: true });
		assert.equal(result.cancelled, false);
		await expectDeliveryAfter(1);
	},
);

for (const completion of ["session_before_compact", "session_compact"]) {
	test(
		"released Pi retains a run completed during " +
			completion +
			" until a later session_compact handler returns",
		{ timeout: 10_000 },
		async (t) => {
			const { session, advance, expectDeliveryAfter } = await releasedWatch(t, {
				afterWatch(pi) {
					if (completion === "session_before_compact")
						pi.on("session_before_compact", () => advance(minute));
					pi.on("session_compact", async () => {
						if (completion === "session_compact") await advance(minute);
						await advance(1);
					});
				},
			});
			await session.compact();
			await expectDeliveryAfter(1_000);
		},
	);
}

for (const event of [
	"session_compact",
	"session_compact_failed",
	"session_tree",
	"agent_settled",
]) {
	test(
		event + " flushes pending updates on the next tick without re-polling",
		async (t) => {
			const advance = clock(t);
			let idle = false;
			const ctx = { ...uiContext().ctx, isIdle: () => idle };
			let polls = 0;
			const { call, fire, messages, events } = await extension(async () =>
				runResponse(++polls === 1 ? "queued" : "completed"),
			);
			const attempts: unknown[] = [];
			events.on(messageChannel, (request) => attempts.push(request));
			await call(ctx, { action: "watch", thread: runUrl });
			await advance(minute);
			await advance(5_000);
			assert.match(
				await call(ctx, { action: "status" }),
				/watching; delivery pending/,
			);
			fire(event, ctx);
			await setImmediate();
			assert.deepEqual(attempts, []);
			assert.deepEqual(messages, []);
			idle = true;
			await advance(1);
			assert.equal(messages.length, 1);
			await advance(minute);
			assert.equal(attempts.length, 1);
			assert.equal(messages.length, 1);
			assert.match(messages[0] ?? "", /success/);
			assert.equal(polls, 2);
			assert.equal(await call(ctx, { action: "status" }), "No active watches.");
			fire("session_shutdown", ctx);
		},
	);
}

test("a streaming turn accepts an immediate native follow-up", async (t) => {
	const advance = clock(t);
	const ctx = {
		...uiContext().ctx,
		isIdle: () => false,
		signal: new AbortController().signal,
	};
	let polls = 0;
	const { call, fire, messages } = await extension(async () =>
		runResponse(++polls === 1 ? "queued" : "completed"),
	);
	await call(ctx, { action: "watch", thread: runUrl });
	await advance(minute);
	assert.equal(messages.length, 1);
	assert.match(messages[0] ?? "", /success/);
	assert.equal(await call(ctx, { action: "status" }), "No active watches.");
	fire("session_shutdown", ctx);
});

test("cancelled tree navigation releases pending delivery once Pi reports idle", async (t) => {
	const advance = clock(t);
	let idle = false;
	const ctx = { ...uiContext().ctx, isIdle: () => idle };
	let polls = 0;
	const { call, fire, messages } = await extension(async () =>
		runResponse(++polls === 1 ? "queued" : "completed"),
	);
	await call(ctx, { action: "watch", thread: runUrl });
	await advance(minute);
	assert.deepEqual(messages, []);
	idle = true;
	await advance(1_000);
	assert.equal(messages.length, 1);
	assert.equal(polls, 2);
	fire("session_shutdown", ctx);
});

test("aborted compaction releases a deferred retry without resetting its failure count", async (t) => {
	const advance = clock(t);
	let idle = true;
	const ctx = { ...uiContext().ctx, isIdle: () => idle };
	let polls = 0;
	const { call, fire, events } = await extension(async () =>
		runResponse(++polls === 1 ? "queued" : "completed"),
	);
	let attempts = 0;
	events.on(messageChannel, (data) => {
		attempts++;
		const request = data as CodexDeveloperMessageRequest;
		request.outcome = { ok: false, reason: "delivery", error: "queue full" };
	});
	await call(ctx, { action: "watch", thread: runUrl });
	await advance(minute);
	assert.match(await call(ctx, { action: "status" }), /attempt 1/);
	idle = false;
	await advance(15_000);
	assert.match(
		await call(ctx, { action: "status" }),
		/watching; delivery pending/,
	);
	assert.equal(attempts, 1);
	idle = true;
	await advance(1_000);
	assert.match(await call(ctx, { action: "status" }), /attempt 2/);
	assert.equal(attempts, 2);
	assert.equal(polls, 2);
	fire("session_shutdown", ctx);
});

test("tree navigation defers only the session pause notice and discards stale notices", async (t) => {
	const advance = clock(t);
	const { ctx, notifications } = uiContext();
	let idle = true;
	ctx.isIdle = () => idle;
	let starting = true;
	const { call, fire, messages } = await extension(async () =>
		starting
			? runResponse("queued")
			: {
					...runResponse("queued"),
					code: 1,
					stdout: "",
					stderr: "spawn gh ENOENT",
				},
	);
	const resumed = runUrl + "1";
	const cancelled = runUrl + "2";
	for (const thread of [runUrl, resumed, cancelled])
		await call(ctx, { action: "watch", thread });
	starting = false;
	idle = false;
	await advance(minute);
	assert.equal(notifications.length, 3);
	assert.deepEqual(messages, []);
	await call(ctx, { action: "watch", thread: resumed });
	await call(ctx, { action: "cancel", thread: cancelled });
	idle = true;
	fire("session_tree", ctx);
	assert.deepEqual(messages, []);
	await advance(1);
	assert.equal(messages.length, 1);
	await advance(5_000);
	assert.equal(messages.length, 1);
	assert.match(messages[0] ?? "", /runs\/8\. .*Install gh/);
	fire("session_shutdown", ctx);
});

for (const event of ["session_start", "session_shutdown"]) {
	test(event + " aborts pending checks and clears the footer", async (t) => {
		const advance = clock(t);
		const late = Promise.withResolvers<ExecResult>();
		const options: ExecOptions[] = [];
		const { call, fire, messages } = await extension(
			async (_command, _args, opts) => {
				if (opts) options.push(opts);
				return options.length === 1 ? runResponse("queued") : late.promise;
			},
		);
		const { ctx, statuses } = uiContext();
		await call(ctx, { action: "watch", thread: runUrl });
		await advance(minute);
		fire(event, ctx);
		assert.equal(options[1]?.signal?.aborted, true);
		assert.equal(statuses.at(-1), undefined);
		late.resolve(runResponse("completed"));
		await advance(5 * minute);
		assert.deepEqual(messages, []);
		assert.equal(options.length, 2);
		assert.equal(await call(ctx, { action: "status" }), "No active watches.");
	});
}

test("cancel all aborts setup and does not let a late snapshot start a watch", async () => {
	const pending = Promise.withResolvers<ExecResult>();
	const started = Promise.withResolvers<AbortSignal>();
	const { call, fire } = await extension(async (_command, _args, options) => {
		assert.ok(options?.signal);
		started.resolve(options.signal);
		return pending.promise;
	});
	const { ctx } = uiContext();
	const receipt = call(ctx, { action: "watch", thread: runUrl });
	const signal = await started.promise;
	assert.match(await call(ctx, { action: "cancel" }), /All watches cancelled/);
	assert.equal(signal.aborted, true);
	pending.resolve(runResponse("in_progress"));
	await assert.rejects(receipt, /interrupted/);
	assert.equal(await call(ctx, { action: "status" }), "No active watches.");
	fire("session_shutdown", ctx);
});
