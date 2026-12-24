// Texts people read in howaboua.github-watch.

import { githubWatchPlugin } from "./plugin.ts";

export const messages = githubWatchPlugin.messages({
	en: {
		kindTitle: "GitHub Watch",
		paneTitle: "Watch",
		tickManage: "Manage watches",
		refresh: "Refresh watches",
		pause: "Pause watch",
		resume: "Resume watch",
		cancel: "Cancel watch",
		cancelPrompt: "Cancel this watch?",
		confirm: "Confirm cancellation",
		keep: "Keep watch",
		empty: "No watches in this session.",
		loading: "Loading watches…",
		paused: "Paused",
		pending: "Delivery pending",
		retry: "Next retry",
		unresolved: "Unresolved threads",
		reviewQuota: "Review bot quota reached",
		last: "Last check",
		next: "Next check",
		webhook: "GitHub App webhook",
		configured: "Configured",
		off: "Off",
		pr: "PR",
		issue: "Issue",
		run: "Run",
		changed: "This watch changed. Refresh and try again.",
		tickUse: "Use",
		tickConfigure: "Configure",
		enabled: "Enable GitHub Watch",
		enabledLine:
			"Let the agent watch pull requests, issues and Actions runs, and hear about changes in the conversation.",
		repoFilter: "Repository filter",
		ghHost: "GitHub host",
		save: "Save",
	},
});
