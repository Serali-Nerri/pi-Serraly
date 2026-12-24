import { githubHost } from "./targets.ts";
import { isCodexReviewSummary, isReviewQuotaNotice } from "./review-quota.ts";
import type { Responses, Validator } from "./responses.ts";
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
} from "./model.ts";

const paging = "pageInfo { hasNextPage endCursor }";
const commentFields = "id updatedAt viewerDidAuthor";
const reviewCommentFields = `${commentFields} url state`;

const commentFieldsWithAuthor = `${commentFields} body author { __typename login }`;
const reviewFields = `${commentFields} state body comments { totalCount }`;
const threadFields = `id isResolved comments(first:100) { nodes { ${reviewCommentFields} } ${paging} }`;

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

interface ExecResult {
	stdout: string;
	stderr: string;
	code: number;
	killed: boolean;
	truncated: boolean;
}

interface RequestOptions {
	cwd: string;
	signal: AbortSignal;
}

export interface GhExecutor {
	exec(
		command: "gh",
		args: string[],
		options: RequestOptions & { timeout: number },
	): Promise<ExecResult>;
}

interface Page<T> {
	nodes: T[];
	pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

export class GitHubGateway {
	private readonly runner: GhExecutor;
	private readonly host: string;
	private readonly read: Responses;
	constructor(runner: GhExecutor, read: Responses, host = "github.com") {
		this.read = read;
		this.runner = runner;
		this.host = githubHost(host);
	}

	private async request(args: string[], options: RequestOptions) {
		options.signal.throwIfAborted();
		let result: ExecResult;
		try {
			if (args[0] === "api") args.push("--hostname", this.host);
			result = await this.runner.exec("gh", args, {
				...options,
				timeout: 30_000,
			});
			options.signal.throwIfAborted();
		} catch (error) {
			options.signal.throwIfAborted();
			if (error instanceof GitHubError) throw error;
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
		const metadata = this.read.envelope.check(value) ? value : undefined;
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

	async account(options: RequestOptions) {
		const result = await this.request(["api", "-i", "user"], options);
		return validate(this.read.accountInfo, result.value).node_id;
	}

	async verifyRepository(repo: string, options: RequestOptions) {
		const result = await this.request(["api", "-i", "repos/" + repo], options);
		if (
			validate(
				this.read.repositoryInfo,
				result.value,
			).full_name.toLowerCase() !== repo
		)
			throw new GitHubError({
				kind: "access",
				summary: "Original repository unavailable.",
				at: Date.now(),
			});
	}

	async repository(options: RequestOptions) {
		const result = await this.request(
			["repo", "view", "--json", "nameWithOwner"],
			options,
		);
		return validate(
			this.read.repoInfo,
			result.value,
		).nameWithOwner.toLowerCase();
	}

	async resolve(
		input: string,
		options: RequestOptions,
		known: readonly WatchTarget[],
	): Promise<WatchTarget> {
		const parsed = parseTargetInput(input, this.host);
		if (parsed.kind === "run") return parsed;
		const { number } = parsed;
		const repo = parsed.repo ?? (await this.repository(options));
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
		const issue = validate(this.read.issueInfo, value);
		const kind = issue.pull_request ? "pr" : "issue";
		return {
			kind,
			repo,
			number,
			url: `https://${this.host}/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`,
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
		const run = validate(this.read.runInfo, response.value);
		if (run.status === "completed")
			return {
				kind: "run",
				completed: true,
				attempt: run.run_attempt,
				conclusion: run.conclusion,
				...tag,
			};
		return { kind: "run", completed: false, ci: run.status, ...tag };
	}

	async pollThread(
		target: Thread,
		options: RequestOptions,
	): Promise<Extract<PollResult, { kind: "thread" }>> {
		const [owner, name] = target.repo.split("/");
		const read = this.read;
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
			const { data } = validate(read.graphData, response.value);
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
					read.record,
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
		const pr =
			target.kind === "pr" ? validate(read.prSchema, first) : undefined;
		const snapshot: ThreadSnapshot = {
			conversation: new Map(),
			userNotices: new Map(),
			unresolved: new Map(),
		};
		if (pr && (pr.merged || pr.state !== "OPEN")) {
			const prState = pr.merged || pr.state === "MERGED" ? "merged" : "closed";
			return { kind: "thread", snapshot, prState, headSha: pr.headRefOid };
		}
		const firstComments =
			pr?.comments ?? validate(read.issueSchema, first).comments;
		for await (const item of pages(
			firstComments,
			"comments",
			commentFieldsWithAuthor,
			read.commentsValidator,
		)) {
			if (item.viewerDidAuthor || isCodexReviewSummary(item)) continue;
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
			read.reviewsValidator,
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
			read.threadsValidator,
		)) {
			if (item.isResolved) continue;
			const versions: [string, string][] = [];
			let url: string | undefined;
			for await (const entry of pages(
				item.comments,
				"comments",
				reviewCommentFields,
				read.reviewCommentsValidator,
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
