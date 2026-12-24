export function isCodexReviewSummary(item: {
	author: { __typename: string; login: string } | null;
	body: string;
}): boolean {
	return (
		item.author?.__typename === "Bot" &&
		item.author.login === "chatgpt-codex-connector" &&
		item.body
			.trimStart()
			.startsWith("<!-- codex-pull-request-review-summary -->")
	);
}

export function isReviewQuotaNotice(item: {
	author: { __typename: string; login: string } | null;
	body: string;
}): boolean {
	if (item.author?.__typename !== "Bot") return false;
	const body = item.body.trim().replace(/\s+/g, " ");
	// Match whole operational notices, never a quota phrase inside actual feedback.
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
