# Building on Shepherdr

For extensions that want workers, need to know whether they run in one, or have something to ask the agent in charge.

## Extension messages

An extension can publish a durable message without importing Shepherdr:

```ts
pi.appendEntry("shepherdr-extension-message", {
	version: 1,
	extension: "your-extension",
	id: "unique-message-id",
	state: "pending",
	message: "Extension-authored text for the controller",
	reply: "Extension-authored reply template", // optional
	blocking: false,
});
```

Use a unique ID per message within the extension. `blocking` says whether replying should wait for resumed work. Omit `reply` for messages requiring human handling. Close a message with another entry using the same `version`, `extension` and `id`, and `state: "closed"`. Local and remote readers follow the active session branch and expose every pending record.

Register the reply handler on Pi's event bus:

```ts
pi.events.on("@howaboua/pi-shepherdr/extension-reply/v1", (event) => {
	const { extension, id, message, respond } = event;
	if (extension !== "your-extension") return;
	respond(handleReply(id, message));
});
```

Claim synchronously with `respond(string | Promise<string>)`. Resolve only after delivering the response and persisting its resulting state. Reject through that promise for validation or delivery errors. Shepherdr returns the opaque result string. Each extension owns one handler and must guard its session lifetime and retry semantics.

Replies use the authenticated peer connection, including across machines, and can reach busy or blocked workers without starting a model turn. Missing handlers fail visibly. An unacknowledged delivery can still have reached its handler, so inspect the target before retrying. Update and reload Shepherdr on both ends and any producing extension that used the previous Ask-specific integration.


## Worker role integration

Every Shepherdr launch carries `--shepherdr-worker`, including remote workers, profiles without prompts and resumed workers. The role survives session resume after the first task. Forks do not inherit the saved role, but a fork opened inside a flagged worker process is still a worker. Sending a task or attaching sharing to an existing agent does not classify it as a worker. Pi Codex Conversion is not required.

Other extensions can query the current role synchronously through public Pi events, including during `session_start`:

```ts
let worker = false;
pi.events.emit("shepherdr:worker-role:v1", {
	sessionManager: ctx.sessionManager,
	reply: (value: boolean) => {
		worker = value;
	},
});
```

No reply means Shepherdr is unavailable. The query adds no model instructions or tools. Worker launch flags describe the process, so new sessions opened inside that process remain workers.

## Worker API

Extensions can discover the worker service through Pi events. The public types are exported from `@thelya/pi-shepherdr/worker-api`. A type-only import keeps Shepherdr optional:

```ts
import type { WorkerService } from "@thelya/pi-shepherdr/worker-api";

const protocol: WorkerService["protocol"] = "@howaboua/pi-shepherdr/workers/v1";
let workers: WorkerService | undefined;
pi.events.emit(`${protocol}/request`, {
	protocol,
	accept: (service: WorkerService) => {
		workers = service;
	},
});
```

No reply means the service is unavailable. Discover again after extension reload. Start work after session startup and resource discovery in a TUI session. Callers own scheduling, eligibility and whether to use `isWorker(ctx)` to exclude workers from their workflow.

`start(ctx, { scope, key, requestId, title, prompt, cwd, workerId?, lifetime? })` submits one task and returns `{ workerId, state }`. Use a stable extension-specific `scope`, a reusable worker `key` and a fresh `requestId` per task. Repeating the latest acknowledged request ID returns its existing status without resending. Persist the receipt before attempting another request. A failed call may have submitted work unless its error has `dispatched: false`. Never retry an uncertain rejection, even with the same ID. Request IDs do not make failed calls replay-safe. Inspection helps establish the outcome but does not clear the uncertain admission.

The default lifetime is `parent`. Set `lifetime: "detached"` explicitly to keep the worker running after its parent exits. Lifetime and working directory cannot change for an existing key. `inspect(ctx, scope, workerId)` reports `working`, `idle` or `closed`; `subscribe(listener)` provides change notifications and returns an unsubscribe function. Ownership is restricted to the caller's selected native session branch and scope, not an access-control boundary between trusted extensions.

Workers run in separate Pi processes. Their final responses use the same monitored delivery as asynchronous `agents` calls, including normal kickoff preparation and rollover admission. The service reuses owned saved sessions and refuses overlapping work. Fresh workers use the `general` profile without its role prompt; resumed sessions retain their saved model, thinking level and name. Fresh workers inherit the family Board and optional shared Notes and cache affinity. Use ordinary Shepherdr controls to manage worker terminals. No automation extension is required.
