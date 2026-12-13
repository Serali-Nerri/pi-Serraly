import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { deliverToSession, failureMessage, pauseMessage } from "./delivery.js";
import { GitHubError, type GitHubGateway } from "./github.js";
import {
	sanitizeDiagnostic,
	type WatchEntry,
	type WatchTarget,
} from "./model.js";
import {
	applyDeliveryOutcome,
	applyPollFailure,
	applyPollSuccess,
	checkTime,
	formatFooter,
	formatStatus,
	resumeWatch,
	startWatch,
	type WatchingEntry,
} from "./policy.js";

type Gateway = Pick<GitHubGateway, "resolve" | "pollRun" | "pollThread">;
type Session = Pick<ExtensionAPI, "events" | "sendUserMessage">;
type Context = Pick<ExtensionContext, "hasUI" | "ui" | "cwd"> &
	Partial<Pick<ExtensionContext, "isIdle" | "signal">>;

const DEFER_RETRY_MS = 1_000;
const SETUP_INTERRUPTED =
	"Watch setup interrupted. Retry in the current session.";

interface Job {
	controller: AbortController;
	timer?: NodeJS.Timeout;
	deferred?: WatchEntry;
	running: boolean;
}

export class WatchManager {
	private readonly watches = new Map<string, WatchEntry>();
	private readonly jobs = new Map<string, Job>();
	private readonly pauseNotices = new Map<string, string>();
	private pauseTimer: NodeJS.Timeout | undefined;
	private flushTimer: NodeJS.Timeout | undefined;
	private readonly gateway: Gateway;
	private readonly pi: Session;
	private context: Context | undefined;
	private generation = 0;
	private session = new AbortController();

	constructor(pi: Session, gateway: Gateway) {
		this.pi = pi;
		this.gateway = gateway;
	}

	setContext(ctx: Context) {
		this.context = ctx;
		this.updateFooter();
	}

	scheduleFlush(ctx?: Context) {
		if (ctx) this.setContext(ctx);
		if (this.flushTimer) return;
		if (
			!this.pauseNotices.size &&
			!this.jobs.values().some((job) => job.deferred)
		)
			return;
		const generation = this.generation;
		this.flushTimer = setTimeout(() => {
			if (generation !== this.generation) return;
			this.flushTimer = undefined;
			this.flushPauseNotices();
			for (const job of this.jobs.values()) {
				if (!job.deferred) continue;
				clearTimeout(job.timer);
				void this.check(job.deferred, job);
			}
		}, 0);
		this.flushTimer.unref();
	}

	private sessionBusyWithoutTurn(): boolean {
		// Pi accepts follow-ups during streaming, but blocks prompts throughout compaction and tree navigation.
		return (
			this.context?.isIdle?.() === false && this.context.signal === undefined
		);
	}

	private flushPauseNotices() {
		clearTimeout(this.pauseTimer);
		if (!this.pauseNotices.size) return;
		if (this.sessionBusyWithoutTurn()) {
			this.pauseTimer = setTimeout(
				() => this.flushPauseNotices(),
				DEFER_RETRY_MS,
			);
			this.pauseTimer.unref();
			return;
		}
		for (const message of this.pauseNotices.values())
			deliverToSession(this.pi, message, Date.now());
		this.pauseNotices.clear();
	}

	private updateFooter() {
		if (this.context?.hasUI)
			this.context.ui.setStatus(
				"github-watch",
				formatFooter(this.watches.values()),
			);
	}

	private remove(url: string) {
		this.pauseNotices.delete(url);
		const job = this.jobs.get(url);
		if (job) {
			clearTimeout(job.timer);
			job.controller.abort();
			this.jobs.delete(url);
		}
		this.watches.delete(url);
	}

	reset(ctx?: Context) {
		this.generation++;
		this.pauseNotices.clear();
		clearTimeout(this.pauseTimer);
		clearTimeout(this.flushTimer);
		this.flushTimer = undefined;
		this.session.abort(new Error(SETUP_INTERRUPTED));
		this.session = new AbortController();
		for (const url of this.jobs.keys()) this.remove(url);
		this.watches.clear();
		if (this.context && this.context !== ctx && this.context.hasUI)
			this.context.ui.setStatus("github-watch", undefined);
		this.context = ctx;
		this.updateFooter();
	}

	status(): string {
		return this.watches.size
			? [...this.watches.values()].map(formatStatus).join("\n")
			: "No active watches.";
	}

	async change(
		action: "watch" | "cancel",
		input: string | undefined,
		ctx: Context,
		signal?: AbortSignal,
	): Promise<string> {
		this.setContext(ctx);
		if (!input?.trim()) {
			if (action === "cancel") {
				this.reset(ctx);
				return "All watches cancelled.";
			}
			throw new Error(
				"thread required: issue/PR or Actions run URL, owner/repo#123, or issue/PR number.",
			);
		}
		const generation = this.generation;
		const controller = new AbortController();
		const setup = AbortSignal.any([
			this.session.signal,
			controller.signal,
			...(signal ? [signal] : []),
		]);
		const options = { cwd: ctx.cwd, signal: setup };
		let startingUrl: string | undefined;
		try {
			const known = [...this.watches.values()].map((entry) => entry.target);
			const target = await this.gateway.resolve(input, options, known);
			if (generation !== this.generation || setup.aborted)
				throw new Error(SETUP_INTERRUPTED);
			const { url } = target;
			const previous = this.watches.get(url);
			if (action === "cancel") {
				const found = previous || this.jobs.has(url);
				this.remove(url);
				this.updateFooter();
				return `${url}: ${found ? "cancelled" : "not watched"}`;
			}
			if (this.jobs.has(url))
				return `${url}: ${previous ? "already watching" : "watch setup in progress"}`;
			const job: Job = { controller, running: false };
			startingUrl = url;
			this.jobs.set(url, job);
			let entry: WatchingEntry | string;
			if (previous) {
				this.pauseNotices.delete(url);
				entry = resumeWatch(previous, Date.now());
			} else {
				const first = await this.poll(target, options);
				if (generation !== this.generation || setup.aborted)
					throw new Error(SETUP_INTERRUPTED);
				if (first.kind === "unchanged")
					throw new Error("Missing initial run state. Retry the watch.");
				entry = startWatch(target, first, Date.now());
			}
			if (typeof entry === "string") {
				this.remove(url);
				return entry;
			}
			this.schedule(entry, job);
			return `${url}: ${previous ? "resumed" : "watching"}; first check ${checkTime(entry.phase.nextCheckAt)}`;
		} catch (error) {
			if (startingUrl && this.jobs.get(startingUrl)?.controller === controller)
				this.remove(startingUrl);
			if (error instanceof GitHubError)
				throw new Error(failureMessage(error.failure));
			throw error;
		}
	}

	private poll(
		target: WatchTarget,
		options: { cwd: string; signal: AbortSignal },
		etag?: string,
	) {
		return target.kind === "run"
			? this.gateway.pollRun(target, etag, options)
			: this.gateway.pollThread(target, options);
	}

	private schedule(entry: WatchEntry, job: Job) {
		this.watches.set(entry.target.url, entry);
		this.updateFooter();
		if (entry.phase.status === "paused") {
			this.jobs.delete(entry.target.url);
			job.controller.abort();
			const { failure } = entry.phase;
			const message = pauseMessage(entry.target, failure);
			if (this.context?.hasUI) this.context.ui.notify(message, "error");
			if (failure.kind !== "delivery") {
				this.pauseNotices.set(entry.target.url, message);
				this.flushPauseNotices();
			}
			return;
		}
		job.timer = setTimeout(
			() => {
				void this.check(job.deferred ?? entry, job);
			},
			Math.max(0, entry.phase.nextCheckAt - Date.now()),
		);
		job.timer.unref();
	}

	private async check(entry: WatchEntry, job: Job) {
		const { signal } = job.controller;
		if (!this.context || signal.aborted || job.running) return;
		job.running = true;
		let next: WatchEntry | undefined = entry;
		if (!entry.pending) {
			try {
				const result = await this.poll(
					entry.target,
					{ cwd: this.context.cwd, signal },
					entry.baseline.kind === "run" ? entry.baseline.etag : undefined,
				);
				if (signal.aborted) return;
				next = applyPollSuccess(entry, result, Date.now());
			} catch (error) {
				if (signal.aborted) return;
				const failure =
					error instanceof GitHubError
						? error.failure
						: {
								kind: "transient" as const,
								summary: sanitizeDiagnostic(
									error instanceof Error
										? error.message
										: "GitHub check failed.",
								),
								at: Date.now(),
							};
				next = applyPollFailure(entry, failure, Math.random());
			}
			if (next.pending && this.context.hasUI)
				for (const warning of next.pending.uiWarnings)
					this.context.ui.notify(warning, "warning");
		}
		if (next.pending && this.sessionBusyWithoutTurn()) {
			// Preserve the retry budget while status shows a pending delivery.
			job.deferred = next;
			next = {
				...next,
				phase: {
					status: "watching",
					nextCheckAt: Date.now() + DEFER_RETRY_MS,
				},
			};
		} else if (next.pending) {
			delete job.deferred;
			const message = next.pending.agentMessage;
			const failure = message
				? deliverToSession(this.pi, message, Date.now())
				: undefined;
			next = applyDeliveryOutcome(next, failure, Date.now());
		}
		job.running = false;
		if (next) this.schedule(next, job);
		else {
			this.remove(entry.target.url);
			this.updateFooter();
		}
	}
}
