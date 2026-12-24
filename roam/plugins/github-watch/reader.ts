import {
	allow,
	constant,
	deny,
	until,
	withAbortSignal,
	type Context,
} from "@earendil-works/pi-roam/v1";
import {
	MachineProcesses,
	type MachineProcessStarter,
} from "@earendil-works/pi-roam/v1/worker/environments";
import {
	SessionHarness,
	type OpenHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import {
	defineDoc,
	type ExecutionEnv,
} from "@earendil-works/pi-roam/v1/worker";
import {
	type RoamFacetHost,
	githubWatchPlugin,
	WatchNotice,
} from "./plugin.ts";
import { GitHubReader, encodeThread, type Request } from "./protocol.ts";
import {
	GitHubError,
	GitHubGateway,
	type GhExecutor,
} from "./shared/github.ts";
import {
	parseTargetInput,
	type WatchFailure,
	type WatchTarget,
} from "./shared/model.ts";
import { githubHost } from "./shared/targets.ts";
import { githubResponses } from "./shared/responses.ts";
import {
	arr,
	bool,
	checkValue,
	int,
	lit,
	map,
	nul,
	obj,
	oneOf,
	opt,
	type Schema,
	str,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";

const responses = githubResponses({
	arr,
	bool,
	lit,
	map,
	nul,
	obj,
	opt,
	str,
	union,
	unknown,
	oneOf: (values) => oneOf(...values),
	int: ({ minimum, maximum }) =>
		int({ min: minimum, ...(maximum !== undefined && { max: maximum }) }),
	compile<T>(schema: Schema<T>) {
		return {
			check: (value: unknown): value is T =>
				checkValue(schema, value) === undefined,
		};
	},
});

function unavailable(summary: string): never {
	throw new GitHubError({ kind: "access", summary, at: Date.now() });
}

const quotaReceipts = defineDoc<{ latest: Record<string, string> }>({
	kind: "howaboua.github-watch.quota-receipts",
	version: 1,
	scope: "conversation",
	checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
	history: "latest",
	fork: "initial",
	initial: () => ({ latest: {} }),
});

export function github(
	starter: MachineProcessStarter,
	env: ExecutionEnv,
	host: string,
	seconds: number,
	ctx: Context,
	authorize?: () => void,
) {
	const runner: GhExecutor = {
		async exec(command, args) {
			authorize?.();
			const timeout = AbortSignal.timeout(seconds * 1000);
			const context = withAbortSignal(timeout, ctx);
			const chunks: Uint8Array[] = [];
			let diagnostic = "";
			let size = 0;
			const child = await starter.start(
				env,
				{
					argv: [command, ...args],
					env: { GH_HOST: githubHost(host), GH_PROMPT_DISABLED: "1" },
					onStderr(bytes) {
						if (diagnostic.length < 2048)
							diagnostic += Buffer.from(bytes.subarray(0, 2048)).toString(
								"utf8",
							);
					},
					onStdout(bytes) {
						size += bytes.length;
						if (size <= 8 * 1024 * 1024) chunks.push(bytes);
					},
				},
				context,
			);
			const close = () => child.close();
			const signal = context.abortSignal;
			signal?.addEventListener("abort", close, { once: true });
			try {
				if (signal?.aborted) close();
				else child.closeStdin();
				const code = await child.exited;
				signal?.throwIfAborted();
				const truncated = size > 8 * 1024 * 1024;
				return {
					stdout: Buffer.concat(chunks).toString("utf8"),
					stderr: diagnostic,
					code,
					killed: truncated,
					truncated,
				};
			} finally {
				signal?.removeEventListener("abort", close);
			}
		},
	};
	return {
		gateway: new GitHubGateway(runner, responses, host),
		options: {
			cwd: env.cwd,
			signal: ctx.abortSignal ?? new AbortController().signal,
		},
	};
}

type Authority = (
	settings: Request["settings"],
	host: string,
) => string | undefined;

async function source(
	harness: OpenHarness,
	starter: MachineProcessStarter,
	input: Request,
	authority: Authority,
	ctx: Context,
) {
	const { conversation, host, timeoutSeconds, pin, environment } = input;
	await harness.ready(ctx);
	const at = await harness.location(conversation, ctx);
	if (!at || harness.closing || (pin && pin.machine !== at.machine))
		unavailable("Original conversation machine unavailable.");
	const { machine } = at;
	const env = await harness.env(at, ctx);
	if (!env || (environment !== undefined && env.id !== environment))
		unavailable("Original environment or Work grant unavailable.");
	const parsed = parseTargetInput(input.thread, host);
	const repo = parsed.repo;
	if (!repo) unavailable("Repository required.");
	const authorize = () => {
		const filter = authority(input.settings, host);
		if (filter === undefined || harness.closing)
			unavailable("GitHub Watch disabled, access withdrawn or host changed.");
		const allowed = filter
			.toLowerCase()
			.split(",")
			.map((x) => x.trim())
			.filter(Boolean);
		if (allowed.length && !allowed.includes(repo))
			unavailable("Repository excluded by the GitHub Watch filter.");
	};
	const client = github(starter, env, host, timeoutSeconds, ctx, authorize);
	const { gateway, options } = client;
	const account = await gateway.account(options);
	if (pin && pin.account !== account)
		unavailable("Original GitHub account unavailable.");

	async function verify() {
		if ((await gateway.account(options)) !== account)
			unavailable("GitHub account changed during check.");
		const current = await harness.location(conversation, ctx);
		if (
			!current ||
			current.machine !== machine ||
			!(await harness.env(current, ctx))
		)
			unavailable("Original machine or Work grant unavailable.");
		authorize();
		ctx.abortSignal?.throwIfAborted();
	}
	return { ...client, account, machine, repo, parsed, verify };
}

async function check(
	harness: OpenHarness,
	starter: MachineProcessStarter,
	input: Request,
	authority: Authority,
	ctx: Context,
) {
	const { gateway, options, parsed, account, machine, repo, verify } =
		await source(harness, starter, input, authority, ctx);
	const target: WatchTarget = input.pin
		? {
				url: input.thread,
				repo,
				number: parsed.number,
				kind:
					parsed.kind === "run"
						? "run"
						: input.thread.endsWith("/pull/" + parsed.number)
							? "pr"
							: "issue",
			}
		: await gateway.resolve(input.thread, options, []);
	const result =
		target.kind === "run"
			? await gateway.pollRun(target, input.etag, options)
			: await gateway.pollThread(target, options);
	await verify();
	return {
		target,
		pin: { machine, account },
		result:
			result.kind === "thread"
				? {
						kind: "thread" as const,
						snapshot: encodeThread(result.snapshot, result.headSha),
						...(result.prState && { prState: result.prState }),
					}
				: result,
	};
}

function failed(error: unknown, ctx: Context) {
	ctx.abortSignal?.throwIfAborted();
	const failure: WatchFailure =
		error instanceof GitHubError
			? error.failure
			: {
					kind: "transient",
					summary: "Conversation machine unavailable.",
					at: Date.now(),
				};
	return { failure };
}

export function serveReader(host: RoamFacetHost, authority: Authority) {
	host.serve(
		GitHubReader,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const processes = self.registry(MachineProcesses);
			const open = async (ctx: Context) => {
				const opened = await until(harness, (v) => v !== undefined, ctx);
				if (!opened) throw new Error("Session unavailable");
				return opened;
			};
			return {
				deliver: async ({ input, text, summary, requestId, kind }, ctx) => {
					const opened = await open(ctx);
					const { conversation } = input;
					try {
						const { gateway, options, repo, verify } = await source(
							opened,
							processes.value,
							input,
							authority,
							ctx,
						);
						await gateway.verifyRepository(repo, options);
						await verify();
					} catch (error) {
						return failed(error, ctx);
					}
					if (kind === "quota") {
						const id = conversationId(conversation);
						await opened.durable.commit(async (tx) => {
							const receipts = await tx.doc(quotaReceipts, id);
							if (receipts.latest[input.thread] === requestId) return;
							await tx.appendEntry(WatchNotice, id, { data: { summary } });
							receipts.latest[input.thread] = requestId;
						}, ctx);
						return { requestId, kind };
					}
					const submissionId = await opened.submit(
						conversation,
						{
							text,
							requestId,
							author: {
								kind: "plugin",
								plugin: githubWatchPlugin.name,
								name: "GitHub Watch",
							},
							entry: { kind: WatchNotice.kind, data: { summary } },
							whenBusy: "steer",
						},
						ctx,
					);
					return { requestId, kind, submissionId };
				},
				check: async (input, ctx) => {
					try {
						return await check(
							await open(ctx),
							processes.value,
							input,
							authority,
							ctx,
						);
					} catch (error) {
						return failed(error, ctx);
					}
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "server" ? allow({}) : deny("Server only")),
		},
	);
}
