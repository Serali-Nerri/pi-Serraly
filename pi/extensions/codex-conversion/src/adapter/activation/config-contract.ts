import type { ModelScopeMode, ModelScopeOverrides } from "./model-scope.ts";

export type ToolDetailsMode = "minimal" | "compact" | "preview";
export const CURRENT_TIME_REMINDER_MINUTES = [0, 30, 60] as const;
export const MIN_NOTEBOOK_HEAP_MIB = 256;
export const MAX_NOTEBOOK_HEAP_MIB = 65_536;

export interface ImageDescriptionModel {
	provider: string;
	model: string;
}

export interface CodexConversionConfig {
	prompt: {
		currentTimeReminderMinutes: (typeof CURRENT_TIME_REMINDER_MINUTES)[number];
	};
	scope: {
		mode: ModelScopeMode;
		modelOverrides: ModelScopeOverrides;
	};
	tools: {
		autoReasoning: boolean;
		customRustBinariesDir: string;
		viewImageFallback: boolean;
		/** Global only. Absent requires selecting a vision model; null marks an invalid selection. */
		imageDescriptionModel?: ImageDescriptionModel | null | undefined;
	};
	ui: {
		statusLine: boolean;
		toolRenaming: boolean;
		toolDetails: ToolDetailsMode;
		backgroundShellWidget: boolean;
		backgroundShellToggleShortcut: string;
		backgroundShellPrevShortcut: string;
		backgroundShellNextShortcut: string;
		backgroundShellCloseShortcut: string;
	};
	notebook: {
		/** Share .pi/notebook.ts with the agent. */
		enabled: boolean;
		maxHeapMiB: number;
		plainCommandOutput: boolean;
	};
}

export const DEFAULT_CODEX_CONVERSION_CONFIG: CodexConversionConfig = {
	prompt: { currentTimeReminderMinutes: 60 },
	scope: { mode: "all", modelOverrides: {} },
	tools: {
		autoReasoning: true,
		customRustBinariesDir: "",
		viewImageFallback: false,
	},
	ui: {
		statusLine: true,
		toolRenaming: true,
		toolDetails: "compact",
		backgroundShellWidget: true,
		backgroundShellToggleShortcut: "alt+w",
		backgroundShellPrevShortcut: "alt+q",
		backgroundShellNextShortcut: "alt+e",
		backgroundShellCloseShortcut: "alt+r",
	},
	notebook: {
		enabled: true,
		maxHeapMiB: 4_096,
		plainCommandOutput: true,
	},
};
