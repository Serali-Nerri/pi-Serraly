import { AsyncLocalStorage } from "node:async_hooks";

// Pi owns the nested call's cancellation signal. A steering yield only
// shortens this call's output wait, never startup, writes or process life.
export const shellObservation = new AsyncLocalStorage<AbortSignal>();

export interface WaitableSession {
	exitCode: number | null | undefined;
	outputVersion: number;
	listeners: Set<() => void>;
}

export function registerAbortHandler(
	signal: AbortSignal | undefined,
	onAbort: () => void,
): () => void {
	if (!signal) return () => {};
	if (signal.aborted) {
		onAbort();
		return () => {};
	}
	const abortListener = () => onAbort();
	signal.addEventListener("abort", abortListener, { once: true });
	return () => signal.removeEventListener("abort", abortListener);
}

export function waitForExitOrInactivity(
	session: WaitableSession,
	idleTimeMs: number,
	maxWaitMs = idleTimeMs,
	signal?: AbortSignal,
	onUpdate?: (elapsedMs: number) => void,
): Promise<number> {
	if (session.exitCode !== undefined && session.exitCode !== null)
		return Promise.resolve(0);
	const yieldSignal = shellObservation.getStore();
	const stopWaiting =
		yieldSignal && signal
			? AbortSignal.any([signal, yieldSignal])
			: (yieldSignal ?? signal);
	if (stopWaiting?.aborted) return Promise.resolve(0);

	const startedAt = Date.now();
	const hardLimitMs = Math.max(idleTimeMs, maxWaitMs);
	let updateTimer: ReturnType<typeof setInterval> | undefined;
	let idleTimer: ReturnType<typeof setTimeout> | undefined;
	let hardTimer: ReturnType<typeof setTimeout> | undefined;
	let lastUpdateAt = 0;
	let outputVersion = session.outputVersion;
	let lastEmittedOutputVersion = session.outputVersion;
	let lastEmittedCompleted =
		session.exitCode !== undefined && session.exitCode !== null;
	return new Promise((resolvePromise) => {
		let abortCleanup: (() => void) | undefined;
		let done = false;
		const cleanup = () => {
			if (idleTimer) clearTimeout(idleTimer);
			if (hardTimer) clearTimeout(hardTimer);
			if (updateTimer) clearInterval(updateTimer);
			abortCleanup?.();
			session.listeners.delete(onWake);
		};
		const finish = () => {
			if (done) return;
			done = true;
			cleanup();
			resolvePromise(Date.now() - startedAt);
		};
		const emitUpdate = (force = false) => {
			if (!onUpdate) return;
			const completed =
				session.exitCode !== undefined && session.exitCode !== null;
			if (
				!force &&
				session.outputVersion === lastEmittedOutputVersion &&
				completed === lastEmittedCompleted
			) {
				return;
			}
			const now = Date.now();
			if (!force && now - lastUpdateAt < 250) return;
			lastUpdateAt = now;
			lastEmittedOutputVersion = session.outputVersion;
			lastEmittedCompleted = completed;
			onUpdate(now - startedAt);
		};
		const onWake = () => {
			if (session.exitCode === undefined || session.exitCode === null) {
				if (session.outputVersion !== outputVersion) {
					outputVersion = session.outputVersion;
					if (idleTimer) clearTimeout(idleTimer);
					idleTimer = setTimeout(finish, idleTimeMs);
				}
				emitUpdate();
				return;
			}
			emitUpdate(true);
			finish();
		};
		idleTimer = setTimeout(finish, idleTimeMs);
		hardTimer = setTimeout(finish, hardLimitMs);
		abortCleanup = registerAbortHandler(stopWaiting, finish);
		if (onUpdate) updateTimer = setInterval(emitUpdate, 250);
		session.listeners.add(onWake);
	});
}
