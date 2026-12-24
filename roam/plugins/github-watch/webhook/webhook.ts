import { createHmac, timingSafeEqual } from "node:crypto";
import { contribute } from "@earendil-works/pi-roam/v1";
import { Http, type HttpRoute } from "@earendil-works/pi-roam/v1/server";
import { type RoamFacetHost, githubWatchPlugin } from "../plugin.ts";
import { webhookSecret } from "./webhook-secret.ts";

export type WebhookEvent =
	| {
			installation: number;
			repo: string;
			kind: "issue" | "pr" | "run";
			number: number;
	  }
	| { installation: number; removed?: string[] };

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positive(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function repository(value: unknown) {
	if (!record(value) || typeof value["full_name"] !== "string") return;
	if (/^[\w.-]+\/[\w.-]+$/.test(value["full_name"]))
		return value["full_name"].toLowerCase();
}

// GitHub signs only the body. Never take a target, installation or action
// from request headers, or pass arbitrary payload data into the watch store.
function target(event: string, body: unknown): WebhookEvent | undefined {
	if (!record(body) || !record(body["installation"])) return;
	const installation = body["installation"]["id"];
	if (!positive(installation)) return;
	if (event === "installation") {
		if (
			(body["action"] === "deleted" || body["action"] === "suspend") &&
			record(body["installation"]["account"]) &&
			!body["repository"]
		)
			return { installation };
		return;
	}
	if (event === "installation_repositories") {
		if (
			body["action"] !== "removed" ||
			!Array.isArray(body["repositories_removed"])
		)
			return;
		const removed = body["repositories_removed"]
			.map(repository)
			.filter((name) => name !== undefined);
		return removed.length ? { installation, removed } : undefined;
	}
	const repo = repository(body["repository"]);
	if (!repo) return;
	switch (event) {
		case "issues":
		case "issue_comment":
			if (record(body["issue"]) && positive(body["issue"]["number"]))
				return {
					installation,
					repo,
					kind: record(body["issue"]["pull_request"]) ? "pr" : "issue",
					number: body["issue"]["number"],
				};
			break;
		case "pull_request":
		case "pull_request_review":
		case "pull_request_review_comment":
		case "pull_request_review_thread":
			if (
				record(body["pull_request"]) &&
				positive(body["pull_request"]["number"])
			)
				return {
					installation,
					repo,
					kind: "pr",
					number: body["pull_request"]["number"],
				};
			break;
		case "workflow_run":
			if (record(body["workflow_run"]) && positive(body["workflow_run"]["id"]))
				return {
					installation,
					repo,
					kind: "run",
					number: body["workflow_run"]["id"],
				};
	}
	return;
}

let configured = false;
export function webhookConfigured() {
	return configured;
}

export function serveWebhook(
	host: RoamFacetHost,
	deliver: (
		event: WebhookEvent,
		ctx: Parameters<HttpRoute>[1],
	) => Promise<void>,
) {
	const secret = webhookSecret();
	configured = !!secret;
	if (!secret) return;

	// Delivery IDs aren't signed. Also remember the authenticated body's
	// digest so changing the ID cannot bypass duplicate suppression.
	const deliveries = new Map<string, string>();
	const digests = new Set<string>();
	const pending = new Map<string, Promise<void>>();
	const handler: HttpRoute = async (request, ctx) => {
		const signature = request.headers.get("x-hub-signature-256") ?? "";
		if (!/^sha256=[a-f0-9]{64}$/.test(signature))
			return { kind: "error", status: 401 };
		const id = request.headers.get("x-github-delivery") ?? "";
		if (!/^[a-zA-Z0-9-]{1,128}$/.test(id))
			return { kind: "error", status: 400 };
		const chunks: Uint8Array[] = [];
		for await (const chunk of request.body(1024 * 1024)) chunks.push(chunk);
		const raw = Buffer.concat(chunks);
		const digest = createHmac("sha256", secret).update(raw).digest();
		if (!timingSafeEqual(digest, Buffer.from(signature.slice(7), "hex")))
			return { kind: "error", status: 401 };
		let body: unknown;
		try {
			body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
		} catch {
			return { kind: "error", status: 400 };
		}
		const event = target(request.headers.get("x-github-event") ?? "", body);
		const accepted = { kind: "json", status: 202, value: null } as const;
		if (!event || deliveries.has(id) || digests.has(signature)) return accepted;
		// An overlapping redelivery shares the write's outcome. Only successful
		// writes enter the replay cache; leave failures retryable.
		const writing = pending.get(id) ?? pending.get(signature);
		if (writing) {
			await writing;
			return accepted;
		}
		if (pending.size >= 256) return { kind: "error", status: 503 };
		const write = deliver(event, ctx);
		pending.set(id, write);
		pending.set(signature, write);
		try {
			await write;
		} finally {
			pending.delete(id);
			pending.delete(signature);
		}
		deliveries.set(id, signature);
		digests.add(signature);
		if (deliveries.size > 4096) {
			const oldest = deliveries.entries().next().value;
			if (oldest) {
				deliveries.delete(oldest[0]);
				digests.delete(oldest[1]);
			}
		}
		return accepted;
	};
	contribute(host, githubWatchPlugin.id("webhook"), (self) => {
		self.contribute(Http, {
			routes: {
				"POST /howaboua/github-watch/webhook": { crossSite: true, handler },
			},
		});
	});
}
