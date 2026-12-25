import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import {
	writeFileSync,
	readFileSync,
	copyFileSync,
	cpSync,
	mkdtempSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
	BACKGROUND_CONTEXT as ctx,
	withTicks,
	until,
} from "@earendil-works/pi-roam/v1";
import { HeldThings } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	builtInPlugin,
	owner,
	testServer,
	testHarness,
	TEST_MODEL_PROVIDER,
	thingsStore,
	ROOT_CONVERSATION,
} from "@earendil-works/pi-roam/v1/testing";
import { WatchStore } from "../polling/store.ts";
import { poll as dispatch, update } from "../polling/updates.ts";
import { GitHubWatchSettingsKind } from "../contract.ts";
import { Fixture } from "./machine/contract.mjs";
import { WatchNotice } from "../plugin.ts";
import {
	fauxAssistantMessage,
	fauxText,
} from "@earendil-works/pi-roam/v1/worker";
import { Previous } from "./version-four.mjs";
import {
	migrateWatches,
	entryFor,
	snapshotOf,
	nudge as webhook,
	nextCheck,
} from "../polling/schedule.ts";

const plugin = join(import.meta.dirname, "..");
// Pi Roam's SSH host cannot start on Windows. Backup still needs Radius.
const leaveOut = ["ssh"];

test(
	"a lost terminal receipt is deduplicated by Durable and the server restores pending feedback before polling",
	{ timeout: 90000 },
	async (t) => {
		const offline = mkdtempSync(join(tmpdir(), "machine-"));
		for (const [file, name] of Object.entries({
			"worker.mjs": "worker.ts",
			"server.mjs": "server.ts",
			"manifest.json": "plugin.json",
			"contract.mjs": "contract.mjs",
		}))
			copyFileSync(
				join(import.meta.dirname, "machine", file),
				join(offline, name),
			);
		let h;
		let server = await testServer(
			{
				plugins: [plugin, offline, TEST_MODEL_PROVIDER],
				leaveOut,
			},
			ctx,
		);
		t.after(async () => {
			try {
				await h?.close(ctx);
			} finally {
				await server.close(ctx);
				rmSync(offline, { recursive: true, force: true });
			}
		});
		const things = await thingsStore(server.host, ctx);
		const places = await things.placesIn(things.pi, ctx);
		const machine = places.find((p) => p.kind === Fixture.name).thing;
		const settings = places.find(
			(p) => p.kind === GitHubWatchSettingsKind.name,
		).thing;
		const location = { machine, folder: server.home };
		h = await testHarness(
			server,
			{
				plugins: [plugin, offline, builtInPlugin("environments")],
				location,
				settings: "agent thing",
			},
			ctx,
		);
		const harness = await h.harness(ctx);
		await harness.ready(ctx);
		const env = await harness.env(location, ctx);
		assert.ok(env);
		let store = await server.host.get(WatchStore, {}, ctx);
		const who = { session: h.session, conversation: ROOT_CONVERSATION };
		const state = (version, account = "acct", done = false) =>
			writeFileSync(
				join(server.home, "fixture"),
				JSON.stringify({ account, version, done }),
			);

		const principal = await owner(server, ctx);
		const manage = (action) =>
			server.host.root(
				async (root) => {
					const ref = await root.get(GitHubWatchSettingsKind.contract, {
						workspace: h.workspace,
						thing: settings,
					});
					return action(withTicks(ref, "manage"), root);
				},
				ctx,
				{ principal },
			);
		const watch = async () =>
			(await manage((ref, root) => ref.dashboard({ session: h.session }, root)))
				.watches[0];
		const poll = () => store.poll({}, ctx);
		const nudge = (kind = "pr", number = 1) =>
			store.nudge({ installation: 1, kind, number, repo: "org/repo" }, ctx);
		const control = async (action) => {
			const { id } = await watch();
			assert.equal(
				await manage((ref, root) =>
					ref.control({ session: h.session, id, action }, root),
				),
				true,
			);
		};
		const calls = () =>
			readFileSync(join(server.home, "calls"), "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
		const count = (endpoint) =>
			calls().filter((x) => x.argv[3] === endpoint).length;
		const notices = async () => {
			const root = await (await h.harness(ctx)).durable.root(ctx);
			return (await root.entries({}, 100, undefined, ctx)).items.filter(
				(e) => e.kind === WatchNotice.kind,
			);
		};

		const target = {
			kind: "run",
			number: 2,
			repo: "org/repo",
			url: "https://github.com/org/repo/actions/runs/2",
		};
		const row = {
			...who,
			settings,
			host: "github.com",
			timeoutSeconds: 30,
			id: "run",
			target,
			pin: { machine, account: "acct" },
			snapshot: {
				headSha: "",
				conversation: [],
				unresolved: [],
				reviewQuota: [],
				etag: '"watch"',
			},
			phase: { status: "watching", nextCheckAt: 0 },
			firstCheck: true,
		};
		const step = async () => {
			const result = await h.host.root(
				(local) => dispatch(row, local, local),
				ctx,
				{ principal: { kind: "server" } },
			);
			return update(row, structuredClone(row), result, Date.now());
		};
		for (const [failure, kind] of [
			["offline", "transient"],
			["timeout", "transient"],
			["invalid", "parse"],
		]) {
			state(failure);
			await step();
			assert.equal(row.phase.status, "retrying");
			assert.equal(row.phase.lastFailure.kind, kind);
			state("a");
			await step();
			assert.equal(row.phase.status, "watching");
			assert.equal(row.pending, undefined);
		}
		assert.deepEqual(await notices(), []);
		for (const [code, kind] of [
			["401", "auth"],
			["403", "access"],
		]) {
			state(code);
			await step();
			assert.equal(row.phase.status, "paused");
			assert.equal(row.phase.failure.kind, kind);
			row.phase = { status: "watching", nextCheckAt: 0 };
		}
		const runReads = count("repos/org/repo/actions/runs/2");
		state("a", "acct", true);
		assert.equal(await step(), "keep");
		assert.equal(row.pending.terminal, true);
		const original = structuredClone(row.pending);
		assert.ok(calls().some((x) => x.argv.includes('If-None-Match: "watch"')));
		await h.restart(ctx);
		const opened = await h.harness(ctx);
		const submit = opened.submit.bind(opened);
		let accepted;
		const missing = t.mock.method(
			opened,
			"submit",
			async (conversation, message, context) => {
				const id = await submit(conversation, message, context);
				accepted = { id, conversation, message };
				throw new Error("Lost receipt");
			},
		);
		h.respond([fauxAssistantMessage([fauxText("ok")])]);
		assert.equal(await step(), "keep");
		assert.ok(accepted);
		await (await opened.durable.submission(accepted.id, ctx)).wait(ctx);
		missing.mock.restore();
		assert.equal(row.phase.status, "retrying");
		assert.equal(row.phase.nextCheckAt - row.phase.lastFailure.at, 15000);
		assert.deepEqual(row.pending, original);
		assert.equal((await notices()).length, 1);
		assert.equal(accepted.conversation, ROOT_CONVERSATION);
		assert.equal(accepted.message.whenBusy, "steer");
		assert.equal(accepted.message.requestId, original.requestId);
		assert.equal(accepted.message.text, original.text);
		await h.restart(ctx);
		assert.equal(await step(), "remove");
		assert.equal((await notices()).length, 1);
		assert.equal(count("repos/org/repo/actions/runs/2"), runReads + 1);
		assert.ok(
			calls().every(
				({ env, argv }) => env.GH_HOST === "github.com" && argv[0] === "gh",
			),
		);
		const before = await notices();
		row.pending = {
			...row.pending,
			kind: "quota",
			requestId: "ghw-quota",
			text: "",
			summary: "Review bot quota reached",
			terminal: false,
		};
		const quota = structuredClone(row);
		const retryQuota = () =>
			h.host.root((local) => dispatch(quota, local, local), ctx, {
				principal: { kind: "server" },
			});
		const receipt = await retryQuota();
		assert.deepEqual(receipt, { kind: "quota", requestId: "ghw-quota" });
		await h.restart(ctx);
		assert.deepEqual(await retryQuota(), receipt);
		assert.equal((await notices()).length, before.length + 1);

		const setEnabled = async (enabled) => {
			await server.host.root(
				async (root) => {
					const ref = await root.get(GitHubWatchSettingsKind.contract, {
						workspace: things.pi,
						thing: settings,
					});
					await withTicks(ref, "configure").setEnabled({ enabled }, root);
				},
				ctx,
				{ principal },
			);
			const held = await h.held(
				settings,
				(x) => x.ref.state.value.kind === "live",
				ctx,
			);
			await until(
				withTicks(held.ref, "use").enabled,
				(v) => v === enabled,
				ctx,
			);
		};
		await setEnabled(false);
		const total = calls().length;
		assert.equal((await retryQuota()).failure.kind, "access");
		assert.equal(calls().length, total);
		await setEnabled(true);
		const role = {
			workspace: things.pi,
			thing: machine,
			party: { kind: "agent", session: h.session },
		};
		await things.setRole(
			{
				...role,
				role: "none",
				source: { kind: "manual" },
				by: { kind: "person", person: principal.person },
			},
			ctx,
		);
		await until(
			await h.host.registry(HeldThings, ctx),
			(holding) =>
				holding &&
				[...holding.things.values()].every((group) =>
					group.every((item) => item.thing !== machine),
				),
			ctx,
		);
		assert.equal((await retryQuota()).failure.kind, "access");
		assert.equal(calls().length, total);
		await things.unsetRole(role, ctx);
		await h.held(machine, (x) => x.granted.has("work"), ctx);

		state("a");
		const held = await h.held(
			settings,
			(x) => x.ref.state.value.kind === "live",
			ctx,
		);
		const use = withTicks(held.ref, "use");
		assert.match(
			await use.watch(
				{ ...who, environment: env.id, thread: "org/repo#1" },
				ctx,
			),
			/watching/,
		);
		assert.ok((await watch()).nextCheckAt >= Date.now() + 419000);
		state("b");
		await nudge();
		await poll();
		assert.equal((await watch()).pending, true);
		assert.equal((await watch()).headSha, "a".repeat(40));
		await control("pause");
		state("c");
		await nudge();
		await poll();
		assert.equal(count("graphql"), 2);
		await h.close(ctx);
		assert.deepEqual(h.errors, []);
		assert.deepEqual(server.errors, []);
		server = await server.restart(ctx);
		store = await server.host.get(WatchStore, {}, ctx);
		assert.equal((await watch()).pending, true);
		const restored = await thingsStore(server.host, ctx);
		const archive = (archived) =>
			restored.setArchived(
				{ parent: restored.pi, workspace: h.workspace, archived },
				ctx,
			);
		const { id } = await watch();
		await archive(true);
		// Make the pending record due without reopening a worker for the archived session.
		await store.control(
			{ session: h.session, settings, id, action: "resume" },
			ctx,
		);
		const archivedCount = calls().length;
		await poll();
		assert.equal(calls().length, archivedCount);
		assert.equal((await store.status(who, ctx))[0].pending, true);
		await archive(false);
		await poll();
		assert.equal(count("graphql"), 2);
		assert.equal((await watch()).headSha, "b".repeat(40));
		assert.equal((await watch()).pending, false);
		await poll();
		assert.equal(count("graphql"), 3);
		assert.equal((await watch()).pending, true);
		state("c", "other");
		await poll();
		assert.equal((await watch()).paused, true);
		assert.equal((await watch()).pending, true);
		await control("cancel");
		assert.equal(await watch(), undefined);
		assert.deepEqual(server.errors, []);
	},
);

test(
	"v4 watches migrate on restart without synthesizing an event or changing ownership",
	{ timeout: 90000 },
	async (t) => {
		const fixture = mkdtempSync(join(tmpdir(), "old-watch-"));
		let server;
		t.after(async () => {
			try {
				await server?.close(ctx);
			} finally {
				rmSync(fixture, { recursive: true, force: true });
			}
		});
		copyFileSync(join(plugin, "plugin.json"), join(fixture, "plugin.json"));
		copyFileSync(
			join(import.meta.dirname, "version-four.mjs"),
			join(fixture, "server.ts"),
		);
		server = await testServer({ plugins: [fixture], leaveOut }, ctx);
		const previous = await server.host.get(Previous, {}, ctx);
		const pin = { machine: "machine", account: "original" };
		const snapshot = {
			headSha: "a".repeat(40),
			conversation: [
				{ id: "z", version: "one" },
				{ id: "a", version: "two" },
			],
			reviewQuota: [{ id: "quota", version: "v1" }],
			unresolved: [
				{
					id: "t",
					url: "https://github.com/org/repo/pull/1#discussion",
					version: "v2",
				},
			],
		};
		const row = {
			session: "archived",
			conversation: ROOT_CONVERSATION,
			settings: "settings",
			host: "github.com",
			timeoutSeconds: 30,
			pollIntervalMinutes: 1,
			id: "old",
			target: {
				repo: "org/repo",
				kind: "pr",
				number: 1,
				url: "https://github.com/org/repo/pull/1",
			},
			pin,
			nextCheckAt: 123,
			snapshot,
			firstCheck: true,
			manualPause: true,
			error: "ghp_secret",
		};
		await previous.put(row, ctx);
		const who = { session: "other", conversation: ROOT_CONVERSATION };
		const host = "ghe.example.com";
		const url = "https://ghe.example.com/org/repo/pull/1";
		await previous.put({ ...row, ...who, id: "public" }, ctx);
		await previous.put(
			{
				...row,
				...who,
				id: "enterprise",
				host,
				target: { ...row.target, url },
			},
			ctx,
		);
		cpSync(plugin, fixture, {
			recursive: true,
			filter: (path) => !/(?:^|[\\/])(?:node_modules|test)$/.test(path),
		});
		server = await server.restart(ctx);
		const store = await server.host.get(WatchStore, {}, ctx);
		const [watch] = await store.status(
			{ session: row.session, conversation: row.conversation },
			ctx,
		);
		assert.equal(watch.headSha, snapshot.headSha);
		assert.equal(watch.unresolved, 1);
		assert.equal(watch.reviewQuotaCount, 1);
		assert.equal(watch.pending, false);
		assert.equal(watch.paused, true);
		assert.doesNotMatch(watch.error, /secret/);
		await t.test(
			"a host change and a settings override preserve scoped cancellation",
			async () => {
				await store.cancel({ ...who, host, thread: row.target.url }, ctx);
				const scope = { session: who.session, settings: "override" };
				const dashboard = await store.dashboard(
					{ ...scope, canControl: true },
					ctx,
				);
				assert.deepEqual(
					dashboard.watches.map((w) => w.url),
					[url],
				);
				const control = (id, action) =>
					store.control({ ...scope, id, action }, ctx);
				assert.equal(await control(row.id, "cancel"), false);
				assert.equal(await control("enterprise", "resume"), false);
				assert.equal(await control("enterprise", "cancel"), true);
				assert.deepEqual(await store.status(who, ctx), []);
			},
		);
		assert.equal(await store.removeSession({ session: row.session }, ctx), 1);
		assert.equal(await store.removeSession({ session: row.session }, ctx), 0);
		assert.deepEqual(server.errors, []);
		for (const from of [1, 2, 3, 4]) {
			const {
				items: [item],
			} = migrateWatches({ items: [row] }, from);
			assert.deepEqual(item.pin, pin);
			assert.equal(item.firstCheck, true);
			assert.deepEqual(snapshotOf(entryFor(item).baseline), snapshot);
		}
		assert.deepEqual(migrateWatches({ items: [{}] }, 1), { items: [] });
	},
);

test("webhooks respect retries and pending receipts, then polling resumes after silence", () => {
	const row = {
		target: { repo: "org/repo", kind: "run", number: 2 },
		host: "github.com",
		snapshot: {
			headSha: "",
			conversation: [],
			unresolved: [],
			reviewQuota: [],
		},
		phase: { status: "watching", nextCheckAt: 60000 },
	};
	const event = { ...row.target, installation: 12 };
	assert.equal(webhook(row, event, 1000), true);
	assert.equal(row.phase.nextCheckAt, 1000);
	assert.equal(nextCheck(row, true, 1000), 901000);
	assert.equal(nextCheck(row, true, 901000), 961000);
	const failure = {
		kind: "rate_limit",
		summary: "limit",
		at: 1000,
		retryAfterMs: 999999,
	};
	update(row, structuredClone(row), { failure }, 1000);
	webhook(row, event, 2000);
	assert.equal(row.phase.nextCheckAt, 601000);
	const result = {
		kind: "run",
		completed: true,
		conclusion: "success",
		attempt: 1,
	};
	row.target.url = "https://github.com/org/repo/actions/runs/2";
	update(row, structuredClone(row), { result }, 601000);
	const pending = structuredClone(row.pending);
	for (const [index, delay] of [15000, 30000, 60000].entries()) {
		const now = 700000 + 100000 * index;
		update(
			row,
			structuredClone(row),
			{ failure: { kind: "delivery", summary: "lost", at: now } },
			now,
		);
		webhook(row, event, now + 1);
		assert.equal(row.phase.nextCheckAt, now + delay);
		assert.equal(row.pending.requestId, pending.requestId);
	}
	const before = structuredClone(row);
	assert.equal(
		update(
			row,
			before,
			{ kind: "update", requestId: "stale", submissionId: 2 },
			950000,
		),
		"keep",
	);
	assert.deepEqual(row, before);
	update(
		row,
		before,
		{ failure: { kind: "delivery", summary: "lost", at: 1000000 } },
		1000000,
	);
	assert.equal(row.phase.status, "paused");
	assert.equal(row.pending.text, pending.text);
});
