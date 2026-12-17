import type { RuntimeContentItem } from "../code-mode/types.ts";
import type { BindingRecipe, PortableState } from "./portable-state.ts";

export interface TsWorkerToolsConfig {
	toolNames: Record<string, string>;
	toolMetadata: unknown[];
	outputHints: Record<string, "command" | "plain-command">;
}

export interface TsWorkerInput {
	previousCheckpointCommitted?: boolean;
	mode?: "live" | "isolated";
	/** Empty source captures the current heap without replaying or replacing it. */
	captureOnly?: boolean;
	/** Restore only these noncolliding durable additions into an existing kernel. */
	restore?: PortableState;
	state: PortableState;
	javascript: string;
	bindings: Record<string, BindingRecipe>;
	toolsVersion: number;
	tools?: TsWorkerToolsConfig;
	maxStateBytes: number;
}
export type TsWorkerCommand =
	| { kind: "start"; runId: number; input: TsWorkerInput }
	| TsWorkerReply;
export type TsWorkerMessage =
	| { kind: "output"; items: RuntimeContentItem[] }
	| { kind: "notify"; text: string }
	| {
			kind: "request";
			id: number;
			operation: "tool" | "import";
			name: string;
			input: unknown;
	  }
	| { kind: "done"; state: PortableState; stateBytes?: Uint8Array }
	| {
			kind: "live-done";
			state: PortableState;
			stateBytes?: Uint8Array;
			unchanged?: boolean;
			skipped: { name: string; reason: string }[];
			sourceStarted: boolean;
			error?: string;
			captureError?: string;
			restoreFailed?: string[];
	  }
	| { kind: "error"; error: string };
export type TsWorkerEnvelope = { runId: number; message: TsWorkerMessage };
export type TsWorkerOutcome = Extract<
	TsWorkerMessage,
	{ kind: "done" | "live-done" }
>;
export interface TsWorkerReply {
	id: number;
	value?: unknown;
	error?: string;
}

export function tsGlobalDeclarations(
	bindings: PortableState["bindings"],
): string {
	const audioOccupied =
		Object.hasOwn(bindings, "audio") && bindings["audio"]?.kind !== "type";
	const contentOccupied = Object.hasOwn(bindings, "content");
	return `
declare const ALL_TOOLS: ReadonlyArray<{name:keyof typeof tools;description:string}>;
declare function text(value: unknown): void;
declare function image(value: unknown, detail?: "auto" | "low" | "high" | "original" | null): void;
${audioOccupied ? "" : "declare function audio(value: unknown): void;"}
${contentOccupied ? "" : "declare function content(value: unknown): void;"}
declare function generatedImage(value: unknown): void;
declare function notify(value: unknown): void;
declare function exit(): never;
declare function store(key: string, value: unknown): void;
declare function load<T = unknown>(key: string): T | undefined;
`;
}
