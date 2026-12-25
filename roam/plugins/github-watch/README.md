# GitHub Watch

The agent keeps an eye on GitHub so neither of you has to refresh the page.

```sh
pi-roam plugin install npm:@thelya/pi-roam-github-watch
```

Ask the agent to watch a pull request, issue or Actions run. Give it a URL, `owner/repo#123` or a local issue or PR number. Supply a separate URL for each Actions run. The conversation's machine needs an authenticated `gh` CLI and a Roam Work grant.

Updates go to the conversation that started the watch. The transcript shows a short summary. A working agent receives the details at its next step. The server keeps the watches across restarts. It never runs `gh` in place of an unavailable machine.

## What triggers an update?

- **Pull requests:** A new head commit, new or edited feedback, or a new, reopened or changed unresolved review thread. The first check includes existing unresolved threads. Resolving a thread alone sends no update. Merging or closing a PR sends a final notice.
- **Issues:** New or edited comments. Closing the issue leaves the watch active.
- **Actions:** The latest attempt finishes. A completed run returns its result immediately.

The watcher ignores the authenticated account's replies, pending reviews, duplicate inline review receipts and the Codex bot's rolling summary. Review bot quota notices alone appear in the transcript without waking the agent. The Watch pane and agent status show the count. Updates contain links, hashes, counts or conclusions. Ask the agent to read the details with `gh`.

## Manage watches

Open **+ → Watch** in a session to see its watches grouped by repository. Follow a target link to GitHub, check unresolved review threads or see the status of a watched Actions run. Times use your device's clock. The pane refreshes every 15 seconds. The refresh button reads Roam's latest results without calling GitHub.

The pane requires **Manage watches** on GitHub Watch and read access to the session. With permission to send messages, you can also pause, resume or cancel a watch. Resume retries a pending update first, otherwise it checks against the saved result. Cancel discards the watch and any pending notification, not the issue, PR or run.

In the session's **Settings → GitHub Watch**, **Override here** creates a session-specific copy of the inherited settings. Watches started under the inherited settings stay visible in **Watch**. You can cancel them there. To pause or resume them, switch back to the original settings first.

You can also ask the agent to list watches, cancel one or cancel all in its conversation. If a conversation has watches on both `github.com` and a GitHub Enterprise host, use the exact URL from the list to cancel a watch on either host. A shorthand such as `owner/repo#123` uses the current **GitHub host**. Archiving stops checks and deliveries until restoration. Removing a session deletes its watches.

Temporary errors and rate limits retry silently, starting at one minute with jitter and doubling up to five minutes. A server retry or reset time can extend the wait to ten minutes. The fifth failure pauses the watch. Invalid responses retry once. Missing CLI, authentication or access failures pause immediately. The pane shows pending deliveries, next retries and redacted errors.

Roam saves an update before submitting it. If the receipt is missing, Roam retries the same notification after 15, 30 and 60 seconds, then pauses with the update retained. A restart or manual resume preserves its identity. The saved result advances, or the terminal watch ends, only after the conversation accepts the update. Acceptance does not confirm the model read it. Restore the original machine, GitHub account and permissions before resuming. To switch machines or accounts, cancel the old watch first.

## Settings

Checks run every minute for issues and Actions runs. PRs get an immediate baseline, then wait seven minutes for the first check and one minute between subsequent checks.

The GitHub host defaults to `github.com`. To use GitHub Enterprise, enter the hostname without a scheme or path and supply URLs on that host. The repository filter accepts comma-separated `owner/repo` names. Leave it empty to allow any repository. Disabling GitHub Watch hides the tool and blocks further checks. A watch that comes due while disabled pauses until you enable the tool and resume it.

## Optional GitHub App

Polling works without an app, including on private repositories your `gh` account can read. On `github.com`, a signed webhook can prompt an earlier check. The plugin still reads GitHub using the original machine and account. It never uses webhook contents as feedback or needs an app private key.

1. Generate a random webhook secret, for example with `openssl rand -hex 32`. Store it outside the workspace in a regular file owned by the Roam server user with mode `0600`. Use 32–256 printable ASCII characters without spaces, with at most one trailing newline. Don't use a symlink. Processes running as that user can read the file, so use this setup only if you trust them.
2. Set `HOWABOUA_GITHUB_WEBHOOK_SECRET_FILE` to the file's absolute path in the Roam server environment. Restart Roam after changing the file or path. Without a valid file the plugin registers no webhook route.
3. Forward HTTPS POST requests for `/howaboua/github-watch/webhook` to Roam. Expose only that route, preserve the request body and GitHub headers, and keep TLS verification enabled.
4. Configure a GitHub App with the public webhook URL and the same secret. Give it read-only access to **Issues**, **Pull requests** and **Actions**. Subscribe to `issues`, `issue_comment`, `pull_request`, `pull_request_review`, `pull_request_review_comment`, `pull_request_review_thread` and `workflow_run`. Install it only on repositories you want covered.

In GitHub Watch settings, **Configured** means Roam loaded the secret. To verify delivery, trigger a matching event and check the app's recent deliveries on GitHub. The receiver checks the SHA-256 signature and accepts bodies up to 1 MiB. It remembers up to 4,096 matching delivery IDs and signatures in memory, not across restarts.

Roam polls until a matching delivery arrives. Events can bring a check forward, but cannot bypass a pause, retry delay or pending notification. After 15 minutes without a matching delivery the watcher checks again and returns to polling. An app removal notice also restores polling.
