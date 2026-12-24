import type { CodexConversionConfig } from "./config.ts";
import type { ExecutionMode } from "./execution-mode.ts";

export interface AdapterState {
	enabled: boolean;
	availableToolNames?: string[] | undefined;
	adapterOwnedToolNames?: string[] | undefined;
	codeModeExtensionToolNames?: string[] | undefined;
	/** Managed names whose provider gates passed at the last projection refresh. */
	activeCodeModeExtensionToolNames?: string[] | undefined;
	/** Last adapter policy and output, used to distinguish external loadout edits. */
	appliedRuntimeKind?: ExecutionMode | undefined;
	appliedRuntimeToolNames?: string[] | undefined;
	appliedActiveToolNames?: string[] | undefined;
	previousToolNames?: string[] | undefined;
	/** Selection to reapply when returning from an out-of-scope model. Tree restore supersedes it. */
	suspendedNestedToolNames?: string[] | undefined;
	hiddenCodeModeToolNames?: readonly string[] | undefined;
	config: CodexConversionConfig;
	executionMode: ExecutionMode;
	/** The last notice the agent got, and what it said about the notebook. */
	bindingStatus?: { id: string; notebook: string | undefined } | undefined;
}
