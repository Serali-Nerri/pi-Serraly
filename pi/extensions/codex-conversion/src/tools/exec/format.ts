import { shellGuidance } from "../../shared/execution-copy.ts";
import type { UnifiedExecResult } from "./session-manager.ts";

export {
	formatRunningShellGuidance,
	shellGuidance,
} from "../../shared/execution-copy.ts";

export function formatUnifiedExecResult(result: UnifiedExecResult): string {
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
		sections.push(`Session ${result.session_id} running. ${shellGuidance()}`);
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
