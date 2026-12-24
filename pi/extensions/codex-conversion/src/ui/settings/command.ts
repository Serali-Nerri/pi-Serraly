import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	DEFAULT_CODEX_CONVERSION_CONFIG,
	type CodexConversionConfig,
} from "../../adapter/activation/config.ts";
import {
	change,
	confirmRecommended,
	onOff,
} from "../../shared/recommended/confirm.ts";
import {
	clearFolderCodexConversionConfig,
	getCodexConversionConfigPath,
	getProjectCodexConversionConfigPath,
	hasFolderCodexConversionConfig,
	isProjectImageDescriptionFallbackBlocked,
	materializeFolderCodexConversionConfig,
	readCodexConversionConfig,
	readEffectiveCodexConversionConfig,
	type CodexConversionConfigScope,
	writeCodexConversionConfig,
} from "../../adapter/activation/config-store.ts";
import { syncAdapter } from "../../adapter/activation/activation.ts";
import {
	getModelScopeOverride,
	withModelScopeOverride,
} from "../../adapter/activation/model-scope.ts";
import type { AdapterState } from "../../adapter/activation/state.ts";
import {
	ROUTABLE_SETTINGS_TABS,
	parseSettingsTab,
	type SettingsTab,
} from "./tabs.ts";
import { openCodexSettingsScreen } from "./screen.ts";
import { MODEL_SCOPE_LABELS } from "./config-items-adapter.ts";

const PCC_COMMAND_COMPLETIONS = [
	...ROUTABLE_SETTINGS_TABS.map(({ id }) => id),
	"recommended",
];
const PCC_USAGE = "Usage: /pcc [tools|display|recommended]";

export function registerPccCommand(
	pi: ExtensionAPI,
	state: AdapterState,
	onConfigApplied?: (
		config: CodexConversionConfig,
		previousConfig: CodexConversionConfig,
	) => void,
): void {
	let pendingApplication: object | undefined;
	const cancelPendingApplication = () => {
		pendingApplication = undefined;
	};
	pi.on("session_start", cancelPendingApplication);
	pi.on("session_shutdown", cancelPendingApplication);

	function configLocation(ctx: ExtensionContext) {
		return {
			cwd: ctx.cwd,
			projectTrusted: ctx.isProjectTrusted(),
		};
	}

	function applySavedConfig(ctx: ExtensionContext): void {
		pendingApplication = undefined;
		try {
			const previousConfig = state.config;
			const config = readEffectiveCodexConversionConfig({
				...configLocation(ctx),
				activatingModel: ctx.model,
			});
			state.config = config;
			onConfigApplied?.(config, previousConfig);
			syncAdapter(pi, ctx, state);
		} catch (error) {
			reportApplicationError(ctx, error);
		}
	}

	function reportApplicationError(ctx: ExtensionContext, error: unknown): void {
		ctx.ui.notify(
			`Could not apply saved settings: ${error instanceof Error ? error.message : String(error)}; reload to retry.`,
			"error",
		);
	}

	function applyEffectiveConfig(ctx: ExtensionCommandContext): void {
		if (pendingApplication) return;
		if (ctx.isIdle()) {
			applySavedConfig(ctx);
			return;
		}
		const pending = (pendingApplication = {});
		ctx.ui.notify(
			"Settings saved; changes will apply when the current run settles.",
			"info",
		);
		// Wait past settled handlers that can start successors, and past manual compaction.
		void (async () => {
			try {
				do {
					await ctx.waitForIdle();
					if (pendingApplication !== pending) return;
				} while (!ctx.isIdle());
				applySavedConfig(ctx);
			} catch (error) {
				if (pendingApplication !== pending) return;
				pendingApplication = undefined;
				reportApplicationError(ctx, error);
			}
		})();
	}

	function saveAndApply(
		ctx: ExtensionCommandContext,
		scope: CodexConversionConfigScope,
		nextConfig: CodexConversionConfig,
		previousConfig?: CodexConversionConfig,
	): boolean {
		if (scope === "folder" && !ctx.isProjectTrusted()) {
			ctx.ui.notify(
				"Trust this folder before changing folder settings",
				"error",
			);
			return false;
		}
		const path =
			scope === "folder"
				? getProjectCodexConversionConfigPath(ctx.cwd)
				: getCodexConversionConfigPath();
		const model = ctx.model;
		let modelOverrides: CodexConversionConfig["scope"]["modelOverrides"] = {};
		// The project draft includes inherited rules for display, not for saving.
		if (model && previousConfig) {
			const next = getModelScopeOverride(
				nextConfig.scope.modelOverrides,
				model,
			);
			const previous = getModelScopeOverride(
				previousConfig.scope.modelOverrides,
				model,
			);
			if (next !== undefined && next !== previous)
				modelOverrides = withModelScopeOverride({}, model, next);
		}
		const writeResult = writeCodexConversionConfig(
			{ ...nextConfig, scope: { ...nextConfig.scope, modelOverrides } },
			path,
			scope === "folder",
		);
		if (!writeResult.ok) {
			ctx.ui.notify(
				`Failed to save Codex settings: ${writeResult.error}`,
				"error",
			);
			return false;
		}
		applyEffectiveConfig(ctx);
		return true;
	}

	async function openSettings(
		ctx: ExtensionCommandContext,
		tab: SettingsTab,
	): Promise<void> {
		if (!ctx.hasUI) {
			ctx.ui.notify(formatCodexSettings(state.config), "info");
			return;
		}
		let configScope: CodexConversionConfigScope =
			hasFolderCodexConversionConfig(ctx.cwd, ctx.isProjectTrusted())
				? "folder"
				: "global";
		if (configScope === "folder") {
			const materialized = materializeFolderCodexConversionConfig(
				ctx.cwd,
				true,
			);
			if (!materialized.ok) {
				ctx.ui.notify(
					`Could not materialize folder Codex settings: ${materialized.error}`,
					"error",
				);
				return;
			}
		}
		const readSelectedConfig = () =>
			configScope === "folder"
				? readEffectiveCodexConversionConfig({
						...configLocation(ctx),
						activatingModel: ctx.model,
					})
				: readCodexConversionConfig();
		await openCodexSettingsScreen(ctx, {
			initialConfig: readSelectedConfig(),
			initialTab: tab,
			onChange: (config, previous) =>
				saveAndApply(ctx, configScope, config, previous),
			configScope: {
				current: () => configScope,
				canUseFolder: ctx.isProjectTrusted(),
				imageDescriptionFallbackBlocked: () =>
					configScope === "folder" &&
					isProjectImageDescriptionFallbackBlocked(),
				path: () =>
					configScope === "folder"
						? getProjectCodexConversionConfigPath(ctx.cwd)
						: getCodexConversionConfigPath(),
				reload: readSelectedConfig,
				set: (scope) => {
					const result =
						scope === "folder"
							? materializeFolderCodexConversionConfig(
									ctx.cwd,
									ctx.isProjectTrusted(),
								)
							: clearFolderCodexConversionConfig(
									ctx.cwd,
									ctx.isProjectTrusted(),
								);
					if (!result.ok) {
						ctx.ui.notify(
							`Could not change Codex settings scope: ${result.error}`,
							"error",
						);
						return undefined;
					}
					configScope = scope;
					applyEffectiveConfig(ctx);
					return readSelectedConfig();
				},
			},
		});
	}

	async function useRecommended(ctx: ExtensionCommandContext): Promise<void> {
		const scope = hasFolderCodexConversionConfig(
			ctx.cwd,
			ctx.isProjectTrusted(),
		)
			? "folder"
			: "global";
		const now =
			scope === "folder"
				? readEffectiveCodexConversionConfig(configLocation(ctx))
				: readCodexConversionConfig();
		const best = DEFAULT_CODEX_CONVERSION_CONFIG;
		const minutes = (value: number) => (value ? `${value} mins` : "off");
		const agreed = await confirmRecommended(ctx, [
			...change(
				"PCC Notebook",
				onOff(now.notebook.enabled),
				onOff(best.notebook.enabled),
			),
			...change(
				"Model scope",
				MODEL_SCOPE_LABELS[now.scope.mode],
				MODEL_SCOPE_LABELS[best.scope.mode],
			),
			...change(
				"Current time reminders",
				minutes(now.prompt.currentTimeReminderMinutes),
				minutes(best.prompt.currentTimeReminderMinutes),
			),
			...change(
				"Auto reasoning",
				onOff(now.tools.autoReasoning),
				onOff(best.tools.autoReasoning),
			),
		]);
		if (!agreed) return;
		const saved = saveAndApply(
			ctx,
			scope,
			{
				...now,
				prompt: best.prompt,
				scope: { ...now.scope, mode: best.scope.mode },
				tools: { ...now.tools, autoReasoning: best.tools.autoReasoning },
				notebook: { ...now.notebook, enabled: best.notebook.enabled },
			},
			now,
		);
		if (saved) ctx.ui.notify("Recommended PCC settings saved.", "info");
	}

	pi.registerCommand("pcc", {
		description: "Configure Codex tools and prompts",
		getArgumentCompletions: (prefix) =>
			PCC_COMMAND_COMPLETIONS.filter((item) =>
				item.startsWith(prefix.trim().toLowerCase()),
			).map((value) => ({ label: value, value })),
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();

			if (arg === "recommended") {
				await useRecommended(ctx);
				return;
			}
			const tab = arg ? parseSettingsTab(arg) : "adapter";
			if (tab) {
				await openSettings(ctx, tab);
				return;
			}
			ctx.ui.notify(PCC_USAGE, "warning");
		},
	});
}

function formatCodexSettings(config: CodexConversionConfig): string {
	return `Codex settings: PCC Notebook ${config.notebook.enabled ? "on" : "off"}, model scope ${MODEL_SCOPE_LABELS[config.scope.mode]}, Rust binaries ${config.tools.customRustBinariesDir || "bundled"}`;
}
