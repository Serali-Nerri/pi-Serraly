import type { UnifiedExecResult } from "./session-manager.ts";

export function shellGuidance(compact: boolean, nested = false): string {
	const tool = nested ? "tools.write_stdin" : "write_stdin";
	if (compact)
		return `Exit auto-reported. Don’t poll. ${tool}: read/send/stop${nested ? " (session_id, not wait)" : ""}.`;
	return `Exit is reported automatically, even when idle. Don’t poll. Use ${tool} with session_id to read output, send input or stop the process (terminate: true).${nested ? " Don’t pass a shell ID to wait." : ""}`;
}

export function formatRunningShellGuidance(
	sessionIds: readonly number[],
	compact: boolean,
): string {
	const label = sessionIds.length === 1 ? "Session" : "Sessions";
	return `${label} ${sessionIds.join(", ")} running. ${shellGuidance(compact, true)}`;
}

export function formatUnifiedExecResult(
	result: UnifiedExecResult,
	compact = false,
): string {
	if (
		result.exit_code === 0 &&
		result.session_id === undefined &&
		!result.truncated
	) {
		return result.output || "Exit code: 0";
	}
	const sections: string[] = [];

	if (result.exit_code !== undefined) {
		sections.push(`Exit code: ${result.exit_code}`);
	}
	if (result.session_id !== undefined) {
		sections.push(
			`Session ${result.session_id} running. ${shellGuidance(compact)}`,
		);
	}
	if (result.truncated) {
		sections.push(
			`[Output truncated${result.original_token_count === undefined ? "" : `; original token count: ${result.original_token_count}`}]`,
		);
	}

	if (result.output || result.session_id === undefined)
		sections.push("Output:", result.output);

	return sections.join("\n");
}
