# GitHub Watch

Watch GitHub issues, pull requests (PRs), and Actions runs in the current Pi session. Nothing starts automatically. The watcher never posts replies or resolves threads.

## Install

Install the extension in Pi and authenticate the GitHub CLI (`gh`) for the repositories you want to watch.

```sh
pi install npm:@thelya/pi-github-watch
```

The `github_watch` tool works with Pi structured tools, native Code Mode, and Codex Conversion.

The host defaults to `github.com`. For GitHub Enterprise, set `GH_HOST` to the hostname (no scheme or path) before starting Pi and authenticate `gh` on that host. URLs must match this host.

## Watch a target

Ask the agent to watch a target. The tool accepts these arguments:

| Arguments | Result |
| --- | --- |
| `{}` | Show usage. |
| `{"action":"watch","thread":"owner/repo#123"}` | Start or resume an issue or PR watch. |
| `{"action":"watch","thread":"https://github.com/owner/repo/actions/runs/123"}` | Watch a run's latest attempt. |
| `{"action":"status"}` | List watches, pending deliveries, next checks, and failure reasons. |
| `{"action":"cancel","thread":"owner/repo#123"}` | Cancel one watch and discard any pending update. |
| `{"action":"cancel"}` | Cancel all watches. |

For issues and PRs, `thread` also accepts a GitHub URL or a number such as `"123"` or `"#123"`. A number uses the repository that `gh repo view` finds in the current directory. Use the full URL for an Actions run.

The first snapshot establishes a baseline. A new PR watch waits seven minutes before its first check. Issues and runs wait one minute. After that, each watch checks once a minute.

## What wakes the session

- New or edited comments, standalone reviews, and changes to the PR head commit trigger updates. Existing conversation history, pending reviews, duplicate inline review receipts, the Codex bot's rolling review summary, and the authenticated account's replies stay quiet.
- The first PR check reports existing unresolved review threads. Later checks report new, reopened, or changed threads. Outdated threads remain visible until resolved. Resolution alone does not trigger an update.
- A closed or merged PR and a completed Actions run trigger one final update. A target that has already finished returns its result immediately without starting a watch. Start another watch for a reopened PR or a later rerun. Issues stay watched until cancellation or session exit.

Updates include links, counts, commit hashes, or run conclusions. Use `gh` to read comment bodies and logs. Known Codex, Cursor Bugbot, and CodeRabbit quota notices appear only in the UI.

When the agent is working, Pi delivers updates after the current tool calls, before the next model request. An update starts a turn when the session is idle. During compaction or branch navigation, GitHub Watch holds updates and pause notices until the session settles. Waiting does not count as a delivery attempt.

GitHub Watch uses Codex Conversion developer messages when available. Codex Conversion reports whether it accepted the update. Otherwise, GitHub Watch calls Pi's native `sendUserMessage` without an acknowledgment. Neither route confirms that the model saw the message. Interrupting Pi before it processes the queue can discard an update.

## Recovery and lifetime

The footer shows counts of watching, retrying, and paused targets. Use `status` for details. If the initial snapshot fails, correct the reported problem and start the watch again.

- Temporary failures and rate limits retry without waking the agent. Delays start at one minute and double to a five-minute cap, with jitter. A server retry or reset time can extend the wait to ten minutes. The fifth consecutive failure pauses the watch.
- A missing `gh` executable, authentication errors, and access errors pause the watch immediately. Install `gh` or add it to `PATH` if Pi cannot find it. An invalid response pauses the watch after two failed checks.
- If the delivery call reports a failure, the watcher keeps the unsent update and retries it after 15, 30, and 60 seconds. It does not poll GitHub or advance the baseline while delivery is pending. If all retries fail, the watch pauses without sending another message through the failing channel.

After you address the cause, repeat `watch` for the same target. The watch resumes after one minute with its previous baseline and any pending update.

Watches survive compaction and navigation within the session tree. Switching sessions, reloading Pi, or exiting discards all watches and pending updates. Reopening the session does not restore them.
