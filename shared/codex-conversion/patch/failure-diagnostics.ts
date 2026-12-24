import type { PatchEnvironment } from "./environment.ts";
import { displayPath, type ExecutePatchError } from "./patch-outcome.ts";
import {
	MAX_DIAGNOSTIC_FILE_BYTES,
	UNCLOSED_NUMBERED_HEADER,
	UNCLOSED_NUMBERED_HINT,
	clipPatchLine,
	nearbyLines,
	buildPartialFailureMessage,
	buildPatchFailureMessage,
} from "../patch-diagnostics.ts";

export type PatchSource = { path: string; contents: string; lines: string[] };

// Keep the executor's raw errors separate from the bounded, actionable tool result.
export class PatchDiagnostic extends Error {
	readonly summary: string;
	readonly recovery: "read" | "retry" | undefined;

	constructor(message: string, summary: string, recovery?: "read" | "retry") {
		super(message);
		this.summary = summary;
		this.recovery = recovery;
	}
}

// Diagnose against the exact environment snapshot used for matching, inside the mutation queue.
export function contextMismatch(
	source: PatchSource,
	expected: string | string[],
): PatchDiagnostic {
	const marker = typeof expected === "string";
	const header = `Failed to find expected lines in ${source.path}:`;
	const message = marker
		? `Failed to find context '${expected}' in ${source.path}`
		: `${header}\n${expected.join("\n")}`;
	if (marker && UNCLOSED_NUMBERED_HEADER.test(expected.trim()))
		return new PatchDiagnostic(
			message,
			`${message}\n${UNCLOSED_NUMBERED_HINT}`,
		);
	const wanted = marker
		? [expected]
		: expected.slice(0, expected.findLastIndex((line) => line !== "") + 1);
	const preview = wanted.find((line) => line.trim())?.trim();
	if (!preview) return new PatchDiagnostic(message, marker ? message : header);
	const summary = marker
		? `Failed to find context '${clipPatchLine(expected)}' in ${source.path}`
		: `${header}\nExpected near: ${clipPatchLine(preview)}`;
	const snippet =
		Buffer.byteLength(source.contents) <= MAX_DIAGNOSTIC_FILE_BYTES
			? nearbyLines(source.lines, wanted)
			: undefined;
	return new PatchDiagnostic(
		message,
		snippet ? `${summary}\n${snippet}` : summary,
		marker ? undefined : snippet ? "retry" : "read",
	);
}

export function describeFailure(
	env: PatchEnvironment,
	error: ExecutePatchError,
) {
	const { action, result } = error;
	const target = action && displayPath(env, action.path);
	const move =
		action?.type === "update" && action.movePath !== undefined
			? displayPath(env, action.movePath)
			: undefined;
	const label = move ? `${target} → ${move}` : target;
	const failedTargets = label ? [label] : [];
	const diagnostic =
		error.cause instanceof PatchDiagnostic ? error.cause : undefined;
	const cause = diagnostic?.summary ?? error.message;
	const message = error.hasPartialSuccess()
		? buildPartialFailureMessage(result, label ?? "", cause)
		: buildPatchFailureMessage(
				cause,
				label ?? "",
				diagnostic?.recovery,
				target,
			);
	return { message, failedTargets };
}
