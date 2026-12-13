type Target<K extends string> = {
	readonly kind: K;
	readonly repo: string;
	readonly number: number;
	readonly url: string;
};

export type WatchTarget = Target<"pr"> | Target<"issue"> | Target<"run">;
export type Thread = Exclude<WatchTarget, Target<"run">>;
export type WorkflowRun = Target<"run">;

export interface ThreadSnapshot {
	readonly conversation: Map<string, string>;
	readonly userNotices: Map<string, string>;
	readonly unresolved: Map<string, { version: string; url: string }>;
}

export type WatchBaseline =
	| {
			readonly kind: "thread";
			readonly seen: ThreadSnapshot;
			readonly headSha?: string;
	  }
	| { readonly kind: "run"; readonly etag?: string };

export type FailureKind =
	| "transient"
	| "rate_limit"
	| "cli"
	| "auth"
	| "access"
	| "parse"
	| "delivery";

export interface WatchFailure {
	readonly kind: FailureKind;
	readonly summary: string;
	readonly retryAfterMs?: number;
	readonly at: number;
}

export interface PendingEvent {
	readonly agentMessage?: string;
	readonly uiWarnings: readonly string[];
	readonly terminal: boolean;
	readonly nextBaseline: WatchBaseline;
}

export type WatchPhase =
	| { readonly status: "watching"; readonly nextCheckAt: number }
	| {
			readonly status: "retrying";
			readonly attempt: number;
			readonly nextCheckAt: number;
			readonly lastFailure: WatchFailure;
	  }
	| {
			readonly status: "paused";
			readonly failure: WatchFailure;
			readonly pausedAt: number;
	  };

export interface WatchEntry {
	readonly target: WatchTarget;
	readonly baseline: WatchBaseline;
	readonly pending?: PendingEvent;
	readonly phase: WatchPhase;
}

export type PollResult =
	| {
			readonly kind: "thread";
			readonly snapshot: ThreadSnapshot;
			readonly prState?: "open" | "closed" | "merged";
			readonly headSha?: string;
	  }
	| { readonly kind: "run"; readonly completed: false; readonly etag?: string }
	| {
			readonly kind: "run";
			readonly completed: true;
			readonly conclusion: string;
			readonly attempt: number;
			readonly etag?: string;
	  }
	| { readonly kind: "unchanged"; readonly etag?: string };

export type TargetInput =
	| WorkflowRun
	| { kind: "thread"; repo?: string; number: number };

export function parseTargetInput(input: string): TargetInput {
	const value = input.trim();
	const run =
		/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)\/?(?:[?#].*)?$/.exec(
			value,
		);
	const url =
		/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)(?:[/?#].*)?$/.exec(
			value,
		);
	const qualified = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(value);
	const bare = /^#?(\d+)$/.exec(value);
	const match = run ?? url ?? qualified;
	if (!match && !bare)
		throw new Error(
			"Use a GitHub issue/PR or Actions run URL, owner/repo#123, or issue/PR number in this repo.",
		);
	const number = Number(match?.[2] ?? bare?.[1]);
	if (!Number.isSafeInteger(number) || number < 1)
		throw new Error(
			`${run ? "Run ID" : "Thread number"} must be a positive safe integer.`,
		);
	const repo = match?.[1]?.toLowerCase();
	if (run && repo)
		return {
			kind: "run",
			repo,
			number,
			url: `https://github.com/${repo}/actions/runs/${number}`,
		};
	return { kind: "thread", number, ...(repo ? { repo } : {}) };
}

export function sanitizeDiagnostic(raw: string): string {
	return raw
		.replace(
			/(["'])(?:\/(?:Users|home|root)\/|[a-z]:[\\/]Users[\\/]).*?\1/gi,
			"[home]",
		)
		.replace(
			/(?:\/(?:Users|home|root)\/|[a-z]:[\\/]Users[\\/])[^\s"'<>]+/gi,
			"[home]",
		)
		.replace(/\b(Bearer|Basic|Authorization:\s*token)\s+\S+/gi, "$1 [redacted]")
		.replace(/(?:gh[pousr]_|github_pat_)[\w-]+/gi, "[redacted]")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 200);
}
