import type { ExecResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	arr,
	bool,
	compile,
	int,
	lit,
	map,
	nul,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	union,
	unknown,
	type Validator,
} from "@earendil-works/pi-schema";
import {
	parseTargetInput,
	sanitizeDiagnostic,
	type FailureKind,
	type PollResult,
	type Thread,
	type ThreadSnapshot,
	type WatchFailure,
	type WatchTarget,
	type WorkflowRun,
} from "./model.js";

const repoInfo = compile(
	obj(
		{ nameWithOwner: str({ pattern: "^[\\w.-]+/[\\w.-]+$" }) },
		{ open: true },
	),
);
const issueInfo = compile(
	obj(
		{ number: int({ minimum: 1 }), pull_request: opt(obj({}, { open: true })) },
		{ open: true },
	),
);
const runInfo = compile(
	union([
		obj(
			{
				status: oneOf([
					"queued",
					"in_progress",
					"waiting",
					"pending",
					"requested",
				]),
			},
			{ open: true },
		),
		obj(
			{
				status: lit("completed"),
				conclusion: str({ pattern: "^[a-z_]+$" }),
				run_attempt: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
			},
			{ open: true },
		),
	]),
);
const envelope = compile(
	obj(
		{
			errors: opt(
				arr(obj({ message: str(), type: opt(str()) }, { open: true })),
			),
			message: opt(str()),
		},
		{ open: true },
	),
);
const graphData = compile(
	obj(
		{
			data: obj(
				{ repository: opt(map(unknown())), node: opt(map(unknown())) },
				{ open: true },
			),
		},
		{ open: true },
	),
);
const record = compile(map(unknown()));
const pageInfo = obj(
	{
		hasNextPage: bool(),
		endCursor: union([str(), nul()]),
	},
	{ open: true },
);
const commentProperties = {
	id: str(),
	updatedAt: str(),
	viewerDidAuthor: bool(),
};
const comment = obj(
	{
		...commentProperties,
		body: str(),
		author: union([
			obj({ __typename: str(), login: str() }, { open: true }),
			nul(),
		]),
	},
	{ open: true },
);
const reviewComment = obj(
	{
		...commentProperties,
		url: str(),
		state: str(),
	},
	{ open: true },
);
const reviewCommentPage = obj(
	{ nodes: arr(reviewComment), pageInfo },
	{ open: true },
);
const reviewThread = obj(
	{
		id: str(),
		isResolved: bool(),
		comments: reviewCommentPage,
	},
	{ open: true },
);
const review = obj(
	{
		...commentProperties,
		state: str(),
		body: str(),
		comments: obj({ totalCount: int({ minimum: 0 }) }, { open: true }),
	},
	{ open: true },
);

const commentPage = obj({ nodes: arr(comment), pageInfo }, { open: true });
const reviewPage = obj({ nodes: arr(review), pageInfo }, { open: true });
const threadPage = obj({ nodes: arr(reviewThread), pageInfo }, { open: true });
const commentsValidator = compile(commentPage);
const reviewsValidator = compile(reviewPage);
const threadsValidator = compile(threadPage);
const reviewCommentsValidator = compile(reviewCommentPage);
const issueSchema = compile(obj({ comments: commentPage }, { open: true }));
const prSchema = compile(
	obj(
		{
			state: oneOf(["OPEN", "CLOSED", "MERGED"]),
			merged: bool(),
			headRefOid: str({ pattern: "^[0-9a-f]{40}$" }),
			comments: commentPage,
			reviews: reviewPage,
			reviewThreads: threadPage,
		},
		{ open: true },
	),
);

const paging = "pageInfo { hasNextPage endCursor }";
const commentFields = "id updatedAt viewerDidAuthor";
const reviewCommentFields = `${commentFields} url state`;

const commentFieldsWithAuthor = `${commentFields} body author { __typename login }`;
const reviewFields = `${commentFields} state body comments { totalCount }`;
const threadFields = `id isResolved comments(first:100) { nodes { ${reviewCommentFields} } ${paging} }`;

function isReviewQuotaNotice(item: Static<typeof comment>): boolean {
	if (item.author?.__typename !== "Bot") return false;
	const body = item.body.trim().replace(/\s+/g, " ");
	switch (item.author.login) {
		case "chatgpt-codex-connector":
			return (
				body ===
				"Codex usage limits have been reached for code reviews. Please check with the admins of this repo to increase the limits by adding credits. Credits must be used to enable repository wide code reviews."
			);
		case "cursor":
			return /^<h3>Bugbot couldn't run - usage limit reached<\/h3> Bugbot is counted against Cursor usage for this user or team, and this run hit a usage or spend limit\. A user or team admin can review and increase usage limits in the \[Cursor dashboard\]\(https:\/\/www\.cursor\.com\/dashboard\/spending\)\. \(requestId: [\w-]+\)$/.test(
				body,
			);
		case "coderabbitai":
			return /^<!-- This is an auto-generated reply by CodeRabbit --> <!-- CodeRabbit review command invocation: [\da-f-]+ --> <details> <summary>✅ Action performed<\/summary> Full review finished\. --- You're currently rate limited under our \[Fair Usage Limits Policy\]\(https:\/\/docs\.coderabbit\.ai\/management\/plans#fair-usage-limits-policy\)\. Your recent PR review activity is in the 95th percentile or higher among CodeRabbit users, so adaptive limits apply\. Your next review will be available in \d+ minutes?\. <\/details>$/.test(
				body,
			);
		default:
			return false;
	}
}

interface Response {
	status: number | undefined;
	headers: Map<string, string>;
	body: string;
}

function splitResponse(stdout: string): Response {
	let body = stdout;
	let status: number | undefined;
	const headers = new Map<string, string>();
	while (body.startsWith("HTTP/")) {
		const boundary = /\r?\n\r?\n/.exec(body);
		const line = /^HTTP\/[\d.]+\s+(\d{3})/.exec(body);
		if (!boundary || !line) break;
		const block = body.slice(0, boundary.index);
		status = Number(line[1]);
		headers.clear();
		for (const line of block.split(/\r?\n/).slice(1)) {
			const colon = line.indexOf(":");
			if (colon > 0)
				headers.set(
					line.slice(0, colon).toLowerCase(),
					line.slice(colon + 1).trim(),
				);
		}
		body = body.slice(boundary.index + boundary[0].length);
	}
	return { status, headers, body };
}

const missingCli =
	/\bENOENT\b|command not found|not recognized as an internal or external command/i;

export function classifyGhFailure(
	result: ExecResult,
	response: Response,
	now: number,
	detail = "",
): WatchFailure {
	const { headers } = response;
	const reason = detail || result.stderr.trim();
	const statusText = /HTTP\s+(\d{3})\b/i.exec(reason)?.[1];
	const status =
		response.status ?? (statusText ? Number(statusText) : undefined);
	const remaining = headers.get("x-ratelimit-remaining");
	const retryAfter = headers.get("retry-after");
	let kind: FailureKind = "transient";
	if (result.killed) {
		return {
			kind,
			at: now,
			summary: result.truncated
				? "GitHub response exceeded the output limit."
				: "GitHub request timed out.",
		};
	}
	if (missingCli.test(result.stderr)) {
		kind = "cli";
	} else if (
		status === 401 ||
		result.code === 4 ||
		/bad credentials|authentication required|gh auth login|not logged (?:in|into)|requires authentication/i.test(
			reason,
		)
	) {
		kind = "auth";
	} else if (
		status === 429 ||
		/rate[_ -]?limit|abuse detection/i.test(reason) ||
		(status === 403 && (remaining === "0" || retryAfter !== undefined))
	) {
		kind = "rate_limit";
	} else if (
		status === 403 ||
		status === 404 ||
		status === 410 ||
		/not a git repository|none of the git remotes|no git remotes/i.test(
			reason,
		) ||
		/not[_ ]found|forbidden|resource not accessible|could not resolve to a/i.test(
			reason,
		)
	) {
		kind = "access";
	} else if (
		status === 400 ||
		status === 422 ||
		/GRAPHQL_VALIDATION_FAILED|undefinedField/i.test(reason)
	) {
		kind = "parse";
	}
	const http = status ? `HTTP ${status}` : "gh request failed";
	const summary = sanitizeDiagnostic(reason || http);
	let retryAfterMs = 0;
	if (retryAfter) {
		retryAfterMs = /^\d+$/.test(retryAfter)
			? Number(retryAfter) * 1000
			: Date.parse(retryAfter) - now;
	}
	const resetAt = headers.get("x-ratelimit-reset");
	if (resetAt && kind === "rate_limit" && (remaining === "0" || !retryAfter)) {
		const reset = Number(resetAt) * 1000;
		if (Number.isFinite(reset))
			retryAfterMs = Math.max(retryAfterMs, reset - now);
	}
	return {
		kind,
		summary,
		at: now,
		...(retryAfterMs > 0 ? { retryAfterMs } : {}),
	};
}

export class GitHubError extends Error {
	readonly failure: WatchFailure;

	constructor(failure: WatchFailure) {
		super(failure.summary);
		this.failure = failure;
	}
}

function invalidResponse(): GitHubError {
	return new GitHubError({
		kind: "parse",
		summary: "Incomplete or invalid GitHub response.",
		at: Date.now(),
	});
}

function validate<T>(validator: Validator<T>, value: unknown): T {
	if (!validator.check(value)) throw invalidResponse();
	return value;
}

interface RequestOptions {
	cwd: string;
	signal: AbortSignal;
}

interface Page<T> {
	nodes: T[];
	pageInfo: Static<typeof pageInfo>;
}

export class GitHubGateway {
	private readonly pi: Pick<ExtensionAPI, "exec">;
	constructor(pi: Pick<ExtensionAPI, "exec">) {
		this.pi = pi;
	}

	private async request(args: string[], options: RequestOptions) {
		options.signal.throwIfAborted();
		let result: ExecResult;
		try {
			result = await this.pi.exec("gh", args, { ...options, timeout: 30_000 });
			options.signal.throwIfAborted();
		} catch (error) {
			options.signal.throwIfAborted();
			const message =
				error instanceof Error ? error.message : "Unable to run gh.";
			const missing =
				(typeof error === "object" &&
					error !== null &&
					"code" in error &&
					error.code === "ENOENT") ||
				missingCli.test(message);
			throw new GitHubError({
				kind: missing ? "cli" : "transient",
				summary: sanitizeDiagnostic(message),
				at: Date.now(),
			});
		}
		const response = splitResponse(result.stdout);
		const { headers, status, body } = response;
		if (status === 304 && !result.killed)
			return { status, headers, value: undefined };
		const failed =
			result.killed ||
			result.code !== 0 ||
			(status !== undefined && status >= 400);
		let value: unknown;
		try {
			value = JSON.parse(body);
		} catch {
			if (!failed) throw invalidResponse();
		}
		const metadata = envelope.check(value) ? value : undefined;
		if (!metadata && !failed) throw invalidResponse();
		const graphErrors = metadata?.errors ?? [];
		if (failed || graphErrors.length) {
			const detail =
				graphErrors
					.map((error) => `${error.type ?? ""} ${error.message}`.trim())
					.join("; ") || metadata?.message;
			throw new GitHubError(
				classifyGhFailure(result, response, Date.now(), detail),
			);
		}
		return { status, headers, value };
	}

	async resolve(
		input: string,
		options: RequestOptions,
		known: readonly WatchTarget[],
	): Promise<WatchTarget> {
		const parsed = parseTargetInput(input);
		if (parsed.kind === "run") return parsed;
		const { number } = parsed;
		let repo = parsed.repo;
		if (!repo) {
			const result = await this.request(
				["repo", "view", "--json", "nameWithOwner"],
				options,
			);
			repo = validate(repoInfo, result.value).nameWithOwner.toLowerCase();
		}
		const existing = known.find(
			(target) =>
				target.kind !== "run" &&
				target.repo === repo &&
				target.number === number,
		);
		if (existing) return existing;
		const { value } = await this.request(
			["api", "-i", `repos/${repo}/issues/${number}`],
			options,
		);
		const issue = validate(issueInfo, value);
		const kind = issue.pull_request ? "pr" : "issue";
		return {
			kind,
			repo,
			number,
			url: `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`,
		};
	}

	async pollRun(
		target: WorkflowRun,
		etag: string | undefined,
		options: RequestOptions,
	): Promise<Exclude<PollResult, { kind: "thread" }>> {
		const args = [
			"api",
			"-i",
			`repos/${target.repo}/actions/runs/${target.number}`,
		];
		if (etag) args.push("-H", `If-None-Match: ${etag}`);
		const response = await this.request(args, options);
		const nextTag = response.headers.get("etag");
		const tag = nextTag ? { etag: nextTag } : {};
		if (response.status === 304) return { kind: "unchanged", ...tag };
		const run = validate(runInfo, response.value);
		if (run.status === "completed")
			return {
				kind: "run",
				completed: true,
				attempt: run.run_attempt,
				conclusion: run.conclusion,
				...tag,
			};
		return { kind: "run", completed: false, ...tag };
	}

	async pollThread(
		target: Thread,
		options: RequestOptions,
	): Promise<Extract<PollResult, { kind: "thread" }>> {
		const [owner, name] = target.repo.split("/");
		const resource = target.kind === "pr" ? "pullRequest" : "issue";
		const query = async (
			fields: string,
			cursor?: string,
			reviewId?: string,
		) => {
			const document = reviewId
				? `query($id:ID!, $cursor:String!) { node(id:$id) { ... on PullRequestReviewThread { ${fields} } } }`
				: `query($owner:String!, $name:String!, $number:Int!${cursor ? ", $cursor:String!" : ""}) {
					repository(owner:$owner,name:$name) { ${resource}(number:$number) { ${fields} } }
				}`;
			const variables = reviewId
				? ["-f", `id=${reviewId}`]
				: [
						"-f",
						`owner=${owner}`,
						"-f",
						`name=${name}`,
						"-F",
						`number=${target.number}`,
					];
			if (cursor) variables.push("-f", `cursor=${cursor}`);
			const response = await this.request(
				["api", "-i", "graphql", "-f", `query=${document}`, ...variables],
				options,
			);
			const { data } = validate(graphData, response.value);
			return reviewId ? data.node : data.repository?.[resource];
		};

		async function* pages<T>(
			first: Page<T>,
			field: string,
			fields: string,
			validator: Validator<Page<T>>,
			reviewId?: string,
		) {
			let page = first;
			const cursors = new Set<string>();
			for (;;) {
				yield* page.nodes;
				if (!page.pageInfo.hasNextPage) return;
				const cursor = page.pageInfo.endCursor;
				if (!cursor || cursors.has(cursor)) throw invalidResponse();
				cursors.add(cursor);
				const connection = `${field}(first:100,after:$cursor) { nodes { ${fields} } ${paging} }`;
				const more = validate(
					record,
					await query(connection, cursor, reviewId),
				);
				page = validate(validator, more[field]);
			}
		}

		const comments = `comments(first:100) { nodes { ${commentFieldsWithAuthor} } ${paging} }`;
		const first = await query(
			target.kind === "issue"
				? comments
				: `
			state merged headRefOid
			${comments}
			reviews(first:100) { nodes { ${reviewFields} } ${paging} }
			reviewThreads(first:100) { nodes { ${threadFields} } ${paging} }
		`,
		);
		const pr = target.kind === "pr" ? validate(prSchema, first) : undefined;
		const snapshot: ThreadSnapshot = {
			conversation: new Map(),
			userNotices: new Map(),
			unresolved: new Map(),
		};
		if (pr && (pr.merged || pr.state !== "OPEN")) {
			const prState = pr.merged || pr.state === "MERGED" ? "merged" : "closed";
			return { kind: "thread", snapshot, prState, headSha: pr.headRefOid };
		}
		const firstComments = pr?.comments ?? validate(issueSchema, first).comments;
		for await (const item of pages(
			firstComments,
			"comments",
			commentFieldsWithAuthor,
			commentsValidator,
		)) {
			if (item.viewerDidAuthor) continue;
			const audience = isReviewQuotaNotice(item)
				? snapshot.userNotices
				: snapshot.conversation;
			audience.set(item.id, item.updatedAt);
		}
		if (!pr) return { kind: "thread", snapshot };
		for await (const item of pages(
			pr.reviews,
			"reviews",
			reviewFields,
			reviewsValidator,
		)) {
			if (item.viewerDidAuthor || item.state === "PENDING") continue;
			// Inline review receipts duplicate the threads below.
			if (
				item.state === "COMMENTED" &&
				(item.comments.totalCount > 0 || !item.body.trim())
			)
				continue;
			snapshot.conversation.set(item.id, `${item.updatedAt}:${item.state}`);
		}
		for await (const item of pages(
			pr.reviewThreads,
			"reviewThreads",
			threadFields,
			threadsValidator,
		)) {
			if (item.isResolved) continue;
			const versions: [string, string][] = [];
			let url: string | undefined;
			for await (const entry of pages(
				item.comments,
				"comments",
				reviewCommentFields,
				reviewCommentsValidator,
				item.id,
			)) {
				if (entry.state === "PENDING") continue;
				url ??= entry.url;
				if (!entry.viewerDidAuthor) versions.push([entry.id, entry.updatedAt]);
			}
			if (url)
				snapshot.unresolved.set(item.id, {
					url,
					version: JSON.stringify(versions),
				});
		}
		return {
			kind: "thread",
			snapshot,
			prState: "open",
			headSha: pr.headRefOid,
		};
	}
}
