import type { ExecutionMode } from "../../adapter/activation/execution-mode.ts";
import { execSourceDescription } from "../../shared/execution-copy.ts";

export {
	DEFAULT_EXEC_OUTPUT_TOKENS,
	DEFAULT_EXEC_YIELD_MS,
	MAX_EXEC_OUTPUT_TOKENS,
	parseExecSource,
} from "../../shared/exec-source.ts";

export const VM_RESET_EXEC = '// @exec: {"reset": true}';

export function cellLanguage(kind: ExecutionMode) {
	return kind === "vm" ? "JavaScript" : "TypeScript";
}

export function execDescription(kind: ExecutionMode, audioAvailable: boolean) {
	return execSourceDescription(
		cellLanguage(kind),
		"\nGlobals: tools, text, " +
			(audioAvailable ? "image, audio" : "image") +
			", notify, generatedImage, store, load, exit, console, ALL_TOOLS",
	);
}

export function scriptErrorStatus(message: string) {
	return /^(?:[A-Za-z]*Error:|Uncaught )/.test(message)
		? message
		: "Script error: " + message;
}
