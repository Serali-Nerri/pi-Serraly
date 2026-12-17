import {
	getSettingsListTheme,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { SettingsList, type TUI } from "@earendil-works/pi-tui";
import type { CodexConversionConfig } from "../../../adapter/activation/config.ts";
import {
	EXECUTION_MODE_LABELS,
	executionModeFromLabel,
	executionModeIssue,
} from "../../../adapter/activation/execution-mode.ts";
import type { CodexSettingsScreenOptions } from "../screen.ts";
import { openCodexConfigInExternalEditor } from "../config-editor.ts";
import { buildConfigSettings, type ConfigSetting } from "../config-items.ts";
import type { SettingsTab } from "../tabs.ts";
import { executionModeDescription } from "../execution-mode-description.ts";

export function createSettingsConfiguration(
	ctx: ExtensionContext,
	options: CodexSettingsScreenOptions,
	tui: TUI,
	done: (result: void) => void,
) {
	let draft = options.initialConfig;
	let activeTab: SettingsTab = options.initialTab ?? "adapter";
	let settingsList: SettingsList;
	let submenuOpen = false;

	const runEditConfig = async () => {
		if (!options.onChange(draft)) {
			ctx.ui.notify("Could not save settings before opening editor", "warning");
			return;
		}
		const result = await openCodexConfigInExternalEditor(
			options.configScope.path(),
			options.configScope.current() === "folder",
			() => tui.stop(),
			() => tui.start(),
			(full) => tui.requestRender(full),
		);
		if (!result.ok) {
			ctx.ui.notify(result.error, "warning");
			return;
		}
		draft = options.configScope.reload();
		options.onChange(draft);
		settingsList = createSettingsList();
		tui.requestRender(true);
	};

	const createSettingsList = () => {
		let list: SettingsList;
		const buildSettings = (): ConfigSetting[] => [
			{
				item: {
					id: "configScope",
					description:
						"Choose where changes are saved. Switching to Global removes this project\u0027s overrides.",
					label: "Editing",
					currentValue:
						options.configScope.current() === "folder"
							? "This project"
							: "Global",
					values: options.configScope.canUseFolder
						? ["Global", "This project"]
						: ["Global"],
				},
			},
			...(activeTab === "adapter"
				? [
						{
							item: {
								id: "executionMode",
								get description() {
									return executionModeDescription(
										draft.executionMode,
										tui.terminal.columns,
									);
								},
								label: "Execution mode",
								currentValue: EXECUTION_MODE_LABELS[draft.executionMode],
								values: Object.values(EXECUTION_MODE_LABELS).filter(
									(label) => !executionModeIssue(executionModeFromLabel(label)),
								),
							},
							update: (value: string, current: CodexConversionConfig) => ({
								...current,
								executionMode: executionModeFromLabel(value),
							}),
						},
					]
				: []),
			...buildConfigSettings(
				activeTab,
				draft,
				options.configScope.current() === "global" ? ctx : { model: ctx.model },
				activeTab === "tools" &&
					options.configScope.imageDescriptionFallbackBlocked(),
			),
		];
		list = new SettingsList(
			buildSettings().map(({ item }) => {
				const originalSubmenu = item.submenu;
				if (!originalSubmenu) return item;
				return {
					...item,
					submenu: (current, doneSubmenu) => {
						submenuOpen = true;
						return originalSubmenu(current, (selected) => {
							submenuOpen = false;
							doneSubmenu(selected);
						});
					},
				};
			}),
			8,
			getSettingsListTheme(),
			(id, value) => {
				const definition = buildSettings().find(({ item }) => item.id === id);
				if (definition?.action === "edit-config") {
					void runEditConfig();
					return;
				}
				if (id === "configScope") {
					const previousValue =
						options.configScope.current() === "folder"
							? "This project"
							: "Global";
					const nextDraft = options.configScope.set(
						value === "This project" ? "folder" : "global",
					);
					if (nextDraft) {
						draft = nextDraft;
						settingsList = createSettingsList();
					} else {
						list.updateValue(id, previousValue);
					}
					tui.requestRender(true);
					return;
				}
				if (!definition?.update) return;
				const previousValue = definition.item.currentValue;
				const nextDraft = definition.update(value, draft);
				if (options.onChange(nextDraft, draft)) {
					draft =
						id === "modelScope" || id === "viewImageFallback"
							? options.configScope.reload()
							: nextDraft;
					for (const { item } of buildSettings())
						list.updateValue(item.id, item.currentValue);
				} else {
					list.updateValue(id, previousValue);
				}
				tui.requestRender();
			},
			() => done(undefined),
		);
		return list;
	};

	settingsList = createSettingsList();
	return {
		get draft() {
			return draft;
		},
		get activeTab() {
			return activeTab;
		},
		get list() {
			return settingsList;
		},
		get submenuOpen() {
			return submenuOpen;
		},
		activateTab(tab: SettingsTab) {
			submenuOpen = false;
			activeTab = tab;
			settingsList = createSettingsList();
		},
	};
}

export type SettingsConfiguration = ReturnType<
	typeof createSettingsConfiguration
>;
