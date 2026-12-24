import { createRequire } from "node:module";

// Retained only so old session entries remain display-only during replay.
export const EXECUTION_MODE_SESSION_ENTRY =
	"pi-codex-conversion-execution-mode";

/** What runs the cells. Psychoscript, or VM Code where it can't run. */
export type ExecutionMode = "psychoscript" | "vm";

export const EXECUTION_MODE_LABELS = {
	psychoscript: "Psychoscript",
	vm: "VM Code",
} as const satisfies Record<ExecutionMode, string>;

let issue: { reason: string | undefined } | undefined;

/** Why this installation can't run Psychoscript, if it can't. */
export function psychoscriptIssue(): string | undefined {
	issue ??= { reason: findPsychoscriptIssue() };
	return issue.reason;
}

function findPsychoscriptIssue(): string | undefined {
	const bun = process.versions["bun"];
	if (
		bun
			? bun.localeCompare("1.4.0", "en", { numeric: true }) < 0
			: Number.parseInt(process.versions.node, 10) < 24
	)
		return "Needs Node.js 24+ or Bun 1.4+.";
	try {
		createRequire(import.meta.url).resolve("psychoscript");
		return undefined;
	} catch {
		return "Psychoscript is missing. Reinstall Pi Codex Conversion with optional dependencies.";
	}
}

export function availableExecutionMode(): ExecutionMode {
	return psychoscriptIssue() ? "vm" : "psychoscript";
}
