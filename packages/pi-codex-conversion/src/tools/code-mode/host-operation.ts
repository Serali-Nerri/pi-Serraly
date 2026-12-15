import type { CodeModeHostSession } from "./host-session.js";

export function cancelOperation(
	session: CodeModeHostSession,
	id: number,
): Error {
	const error = abortError();
	try {
		session.send({ type: "operation/cancel", id });
	} catch {
		// Host teardown is already authoritative.
	}
	session.rejectOperation(id, error);
	return error;
}

export function operationAbort(
	session: CodeModeHostSession,
	id: number,
): () => void {
	return () => {
		cancelOperation(session, id);
	};
}

export function observeYield(
	session: CodeModeHostSession,
	id: number,
	signal?: AbortSignal,
): () => void {
	const yieldObservation = () => {
		try {
			session.send({ type: "operation/yield", id });
		} catch {
			// Teardown settles the original operation.
		}
	};
	if (signal?.aborted) yieldObservation();
	else signal?.addEventListener("abort", yieldObservation, { once: true });
	return () => signal?.removeEventListener("abort", yieldObservation);
}

export function abortError(): Error {
	const error = new Error("Code-mode operation aborted");
	error.name = "AbortError";
	return error;
}

export function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw abortError();
}

export function toError(error: unknown): Error {
	return error instanceof Error ? error : new Error(String(error));
}
