import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { CodexDeveloperMessageRequest } from "@thelya/pi-codex-conversion/developer-messages";
import {
	sanitizeDiagnostic,
	type FailureKind,
	type PollResult,
	type Thread,
	type ThreadSnapshot,
	type WatchFailure,
	type WatchTarget,
	type WorkflowRun,
} from "./model.js";

export function feedbackMessage(
	thread: Thread,
	snapshot: ThreadSnapshot,
	conversationChanges: number,
	headChange?: { before: string; after: string },
): string {
	const parts = [`GitHub watch: ${thread.url}.`];
	if (headChange)
		parts.push(
			`PR head: ${headChange.before} → ${headChange.after}. Diff: gh pr diff ${thread.number} --repo ${thread.repo}`,
		);
	const pending = [...snapshot.unresolved.values()];
	if (thread.kind === "pr")
		parts.push(`${pending.length} unresolved review thread(s).`);
	if (pending.length) {
		parts.push(
			`Unresolved: ${pending
				.slice(0, 8)
				.map((item) => item.url)
				.join(
					" ",
				)}${pending.length > 8 ? ` (${pending.length - 8} more)` : ""}.`,
		);
		parts.push(
			"gh api graphql: paginate reviewThreads and comments; skip isResolved threads.",
		);
	}
	if (conversationChanges)
		parts.push(
			`${conversationChanges} conversation/review update(s). Context: gh ${thread.kind === "pr" ? "pr" : "issue"} view ${thread.number} --repo ${thread.repo} --comments`,
		);
	parts.push(
		"Assess feedback against task scope. If replying, verify posting account and post the fix or rationale in its discussion.",
	);
	if (thread.kind === "pr")
		parts.push(
			"Resolve only after the work is complete. Skip unchanged resolved threads.",
		);
	return parts.join("\n");
}

export function runResult(
	run: WorkflowRun,
	snapshot: Extract<PollResult, { completed: true }>,
): string {
	return `GitHub Actions: ${run.url} ${snapshot.conclusion} (attempt ${snapshot.attempt}). Details: gh run view ${run.number} --repo ${run.repo}`;
}

const guidance: Record<FailureKind, string> = {
	transient:
		"GitHub requests failed. Check connectivity and GitHub availability.",
	rate_limit: "GitHub rate limit reached. Wait for the limit to reset.",
	cli: "GitHub CLI (gh) is unavailable. Install gh or add it to PATH.",
	auth: "GitHub authentication failed. Check gh auth status.",
	access: "Target unavailable. Verify the URL and repository permissions.",
	parse: "Unexpected GitHub response. Check the response with gh api.",
	delivery:
		"Could not deliver an update to this session. The update is still pending.",
};

export function failureMessage(failure: WatchFailure): string {
	return `${guidance[failure.kind]} ${failure.summary}`.trim();
}

export function pauseMessage(
	target: WatchTarget,
	failure: WatchFailure,
): string {
	return `GitHub watch paused: ${target.url}. ${failureMessage(failure)} Resume with github_watch({action:"watch", thread:"${target.url}"}).`;
}

export function deliverToSession(
	pi: Pick<ExtensionAPI, "events" | "sendUserMessage">,
	content: string,
	now: number,
): WatchFailure | undefined {
	const request: CodexDeveloperMessageRequest = {
		protocol: 1,
		content,
		message: { customType: "github-watch", content, display: true },
		options: { deliverAs: "followUp", triggerTurn: true },
	};
	try {
		pi.events.emit(
			"@howaboua/pi-codex-conversion.developer-custom-message/v1",
			request,
		);
		if (request.outcome?.ok) return;
		if (request.outcome?.reason === "delivery")
			return {
				kind: "delivery",
				summary: sanitizeDiagnostic(request.outcome.error),
				at: now,
			};
		pi.sendUserMessage(content, { deliverAs: "followUp" });
	} catch (error) {
		return {
			kind: "delivery",
			summary: sanitizeDiagnostic(
				error instanceof Error ? error.message : "Session delivery failed.",
			),
			at: now,
		};
	}
}
