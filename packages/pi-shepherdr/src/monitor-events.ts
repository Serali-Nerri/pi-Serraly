import type { CoreConnection } from "./core/backend.js";
import type { MonitoringIssue } from "./types.js";

interface SubscriptionAttempt {
	controller: AbortController;
}

interface Subscription {
	attempt: SubscriptionAttempt;
	key: string;
	unsubscribe: () => void;
}

interface MonitorEventsOptions {
	client: CoreConnection;
	reconnect?: boolean;
	onChange: (terminal?: string) => void;
	reconcile: () => Promise<void>;
	onWarning: (issue: MonitoringIssue) => void;
	onRecovered: () => void;
	targets: () => string[];
}

export class MonitorEvents {
	private readonly options: MonitorEventsOptions;
	private active = false;
	private epoch = 0;
	private dirty = false;
	private resync = false;
	private refreshTask: Promise<void> | undefined;
	private pending: SubscriptionAttempt | undefined;
	private reconnectTimer: NodeJS.Timeout | undefined;
	private subscription: Subscription | undefined;
	private readonly watched = new Set<string>();
	private warning: "degraded" | "unavailable" | undefined;

	constructor(options: MonitorEventsOptions) {
		this.options = options;
	}

	async start(): Promise<void> {
		this.active = true;
		await this.refresh();
	}

	stop(): void {
		this.active = false;
		this.epoch += 1;
		this.dirty = false;
		this.resync = false;
		this.cancelPending();
		this.closeSubscription();
		this.watched.clear();
		this.warning = undefined;
		this.clearReconnect();
	}

	async refresh(): Promise<void> {
		this.dirty = this.active;
		this.clearReconnect();
		const key = this.targetKey();
		if (!this.active || key === "[]") {
			this.cancelPending();
			this.closeSubscription();
			this.watched.clear();
			if (this.active) this.recovered();
		}
		while (this.dirty || this.refreshTask) {
			this.refreshTask ??= Promise.resolve().then(async () => {
				while (this.active && this.dirty) {
					this.dirty = false;
					await this.update();
				}
			});
			const task = this.refreshTask;
			try {
				await task;
			} finally {
				if (this.refreshTask === task) this.refreshTask = undefined;
			}
		}
	}

	retry(): Promise<void> {
		this.resync = true;
		return this.refresh();
	}

	private targetKey(): string {
		return JSON.stringify([...new Set(this.options.targets())].sort());
	}

	private syncWatched(targets: string[]): boolean {
		let added = false;
		const next = new Set(targets);
		for (const id of this.watched) {
			if (!next.has(id)) this.watched.delete(id);
		}
		for (const id of next) {
			if (!this.watched.has(id)) {
				this.watched.add(id);
				added = true;
			}
		}
		return added;
	}

	private async update(): Promise<void> {
		const epoch = this.epoch;
		let attempt: SubscriptionAttempt | undefined;
		try {
			const resynced = this.resync;
			if (this.resync) {
				this.resync = false;
				// Reconcile changes missed during the outage before restoring coverage.
				await this.options.reconcile();
				if (!this.active || epoch !== this.epoch) return;
			}
			const targets = [...new Set(this.options.targets())].sort();
			const key = JSON.stringify(targets);
			if (key === "[]") {
				this.watched.clear();
				this.closeSubscription();
				this.recovered();
				return;
			}
			let needsReconcile = false;
			if (!this.subscription) {
				this.syncWatched(targets);
				const candidate = { controller: new AbortController() };
				attempt = candidate;
				this.pending = candidate;
				const unsubscribe = await this.options.client.subscribe(
					this.watched,
					(terminal) => {
						if (this.isLive(candidate)) this.options.onChange(terminal);
					},
					() => this.disconnected(candidate),
					candidate.controller.signal,
				);
				if (!this.isLive(candidate)) {
					unsubscribe();
					return;
				}
				const liveTargets = [...new Set(this.options.targets())].sort();
				const liveKey = JSON.stringify(liveTargets);
				if (liveKey === "[]") {
					unsubscribe();
					this.watched.clear();
					this.recovered();
					return;
				}
				this.syncWatched(liveTargets);
				this.closeSubscription();
				this.subscription = {
					attempt: candidate,
					key: liveKey,
					unsubscribe,
				};
				this.pending = undefined;
				needsReconcile = true;
			} else if (this.subscription.key !== key) {
				// Update watched targets in place without tearing down the Core stream.
				const added = this.syncWatched(targets);
				this.subscription.key = key;
				needsReconcile = added;
			}
			if (needsReconcile) {
				// Reconcile after subscription setup or target addition to cover handover transitions.
				await this.options.reconcile();
				if (!this.active || epoch !== this.epoch) return;
				if (this.subscription && this.subscription.key !== this.targetKey()) {
					this.dirty = true;
					return;
				}
			} else if (resynced && this.subscription?.key !== this.targetKey()) {
				this.dirty = true;
				return;
			}
			if (this.subscription) this.recovered();
		} catch (error) {
			if (
				!this.active ||
				epoch !== this.epoch ||
				attempt?.controller.signal.aborted
			)
				return;
			const failure = error instanceof Error ? error : new Error(String(error));
			this.warn();
			if (this.options.reconnect === false) throw failure;
			this.scheduleReconnect();
		} finally {
			if (attempt && this.pending === attempt) this.cancelPending();
		}
	}

	private isLive(attempt: SubscriptionAttempt): boolean {
		return (
			this.active &&
			!attempt.controller.signal.aborted &&
			(this.pending === attempt || this.subscription?.attempt === attempt)
		);
	}

	private cancelPending(): void {
		const pending = this.pending;
		this.pending = undefined;
		pending?.controller.abort();
	}

	private closeSubscription(): void {
		const subscription = this.subscription;
		this.subscription = undefined;
		subscription?.attempt.controller.abort();
		subscription?.unsubscribe();
	}

	private disconnected(attempt: SubscriptionAttempt): void {
		if (!this.isLive(attempt)) return;
		if (this.subscription?.attempt === attempt) this.closeSubscription();
		if (this.pending === attempt) this.cancelPending();
		this.warn();
		this.scheduleReconnect();
	}

	private warn(): void {
		const state = this.subscription ? "degraded" : "unavailable";
		if (this.warning === state) return;
		this.warning = state;
		const message =
			state === "degraded"
				? "Some agent status updates may be delayed. Existing monitoring is still active."
				: "Agent status updates are unavailable.";
		this.options.onWarning({
			state,
			message: `${message}${this.options.reconnect === false ? "" : " Retrying automatically."}`,
		});
	}

	private recovered(): void {
		if (!this.warning) return;
		this.warning = undefined;
		this.options.onRecovered();
	}

	private clearReconnect(): void {
		if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
		this.reconnectTimer = undefined;
	}

	private scheduleReconnect(): void {
		if (!this.active || this.options.reconnect === false || this.reconnectTimer)
			return;
		const epoch = this.epoch;
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined;
			void this.retry().catch(() => {
				if (!this.active || epoch !== this.epoch) return;
				this.warn();
				this.scheduleReconnect();
			});
		}, 1_000);
		this.reconnectTimer.unref();
	}
}
