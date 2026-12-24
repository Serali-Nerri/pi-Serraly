// Server facet of howaboua.pcc: persists PCC settings.

import {
	str,
	bool,
	defineFacet,
	int,
	type JsonValue,
	map,
	obj,
	oneOf,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { PccSettingsKind, RECOMMENDED, ToolExposure } from "./contract.ts";
import {
	MODEL_SCOPE_MODES,
	type ModelScopeMode,
	normalizeModelOverrideKey,
} from "./model-scope.ts";
import { pccPlugin } from "./plugin.ts";
import { serveTerminals } from "./shell/terminal-server.ts";
import { inheritedSettings } from "./shared/roam-settings/inherited.ts";

type StoredSettings = {
	viewImageFallback: boolean;
	imageDescriptionModel: string;
	autoReasoning: boolean;
	timeReminderMinutes: number;
	modelScope: ModelScopeMode;
	modelOverrides: Record<string, boolean>;
	cells: boolean;
	notebook: boolean;
	allowShell: boolean;
	toolExposure: ToolExposure;
};

const EMPTY_SETTINGS: StoredSettings = {
	viewImageFallback: false,
	imageDescriptionModel: "",
	...RECOMMENDED,
	modelOverrides: {},
	allowShell: true,
	toolExposure: {},
};

/** Two engines and two prompt styles became one of each. */
function withoutChoices(old: JsonValue, from: number): JsonValue {
	if (!old || typeof old !== "object" || Array.isArray(old)) return old;
	const { executionMode, compactGuidelines: _style, ...kept } = old;
	return from === 7
		? kept
		: { ...kept, cells: executionMode !== "off", notebook: true };
}

const SettingsValue = pccPlugin.thingValue<
	typeof PccSettingsKind,
	StoredSettings
>(PccSettingsKind, "config", {
	version: 8,
	schema: obj({
		viewImageFallback: bool(),
		imageDescriptionModel: str(),
		autoReasoning: bool(),
		timeReminderMinutes: int({ min: 0, max: 1440 }),
		modelScope: oneOf(...MODEL_SCOPE_MODES),
		modelOverrides: map(bool()),
		cells: bool(),
		notebook: bool(),
		allowShell: bool(),
		toolExposure: ToolExposure,
	}),
	empty: EMPTY_SETTINGS,
	migrate: (old, from) => {
		if (from > 1) old = withoutChoices(old, from);
		if (from === 6 || from === 7) return old as StoredSettings;
		if (from === 5 && typeof old === "object" && old !== null)
			return { ...(old as StoredSettings), toolExposure: {} };
		if (from === 4 && typeof old === "object" && old !== null) {
			const {
				toolDetails: _details,
				toolRenaming: _renaming,
				...settings
			} = old as StoredSettings & {
				toolDetails: string;
				toolRenaming: boolean;
			};
			return { ...settings, toolExposure: {} };
		}
		if ((from === 2 || from === 3) && typeof old === "object" && old !== null) {
			const {
				autoReasoning,
				timeReminderMinutes,
				modelScope,
				modelOverrides,
				cells,
				notebook,
				allowShell,
			} = old as StoredSettings;
			return {
				...EMPTY_SETTINGS,
				autoReasoning,
				timeReminderMinutes,
				modelScope,
				modelOverrides,
				cells,
				notebook,
				allowShell,
			};
		}
		if (from === 1 && typeof old === "object" && old !== null) {
			const v1 = old as Partial<StoredSettings>;
			return {
				...EMPTY_SETTINGS,
				timeReminderMinutes:
					typeof v1.timeReminderMinutes === "number"
						? Math.max(0, Math.min(1440, Math.trunc(v1.timeReminderMinutes)))
						: EMPTY_SETTINGS.timeReminderMinutes,
				modelOverrides: {},
			};
		}
		return { ...EMPTY_SETTINGS, modelOverrides: {} };
	},
});

export default defineFacet((host, _self) => {
	serveTerminals(host);
	thingServer(host, PccSettingsKind, {
		values: [SettingsValue],
		making: async (made, ctx) => {
			await SettingsValue.start(
				made.thing,
				await inheritedSettings(
					PccSettingsKind,
					made,
					{ ...EMPTY_SETTINGS, modelOverrides: {} },
					ctx,
				),
				ctx,
			);
		},
		implement: ({ thing, self }) => {
			const settings = SettingsValue.at(self, thing);
			return {
				viewImageFallback: () =>
					self.derive([settings.value], ([s]) => s.viewImageFallback),
				setViewImageFallback: async ({ value }, ctx) => {
					await settings.update((draft) => {
						draft.viewImageFallback = value;
						return draft;
					}, ctx);
					return value;
				},
				imageDescriptionModel: () =>
					self.derive([settings.value], ([s]) => s.imageDescriptionModel),
				setImageDescriptionModel: async ({ value }, ctx) => {
					value = value.trim();
					if (value && !normalizeModelOverrideKey(value))
						throw new Error("Expected provider/modelId");
					await settings.update((draft) => {
						draft.imageDescriptionModel = value;
						return draft;
					}, ctx);
					return value;
				},
				autoReasoning: () =>
					self.derive([settings.value], ([s]) => s.autoReasoning),
				timeReminderMinutes: () =>
					self.derive([settings.value], ([s]) => s.timeReminderMinutes),
				modelScope: () => self.derive([settings.value], ([s]) => s.modelScope),
				modelOverrides: () =>
					self.derive([settings.value], ([s]) => s.modelOverrides),
				cells: () => self.derive([settings.value], ([s]) => s.cells),
				notebook: () => self.derive([settings.value], ([s]) => s.notebook),
				allowShell: () => self.derive([settings.value], ([s]) => s.allowShell),
				toolExposure: () =>
					self.derive([settings.value], ([s]) => s.toolExposure),
				setToolExposure: async ({ ids, mode }, ctx) => {
					let next: ToolExposure = {};
					await settings.update((draft) => {
						const modes = new Map(Object.entries(draft.toolExposure));
						for (const id of ids) {
							if (mode === null) modes.delete(id);
							else modes.set(id, mode);
						}
						next = Object.fromEntries(modes);
						draft.toolExposure = next;
						return draft;
					}, ctx);
					return next;
				},
				setAutoReasoning: async ({ enabled }, ctx) => {
					await settings.update((draft) => {
						draft.autoReasoning = enabled;
						return draft;
					}, ctx);
					return enabled;
				},
				setTimeReminderMinutes: async ({ minutes }, ctx) => {
					await settings.update((draft) => {
						draft.timeReminderMinutes = minutes;
						return draft;
					}, ctx);
					return minutes;
				},
				setModelScope: async ({ scope }, ctx) => {
					await settings.update((draft) => {
						draft.modelScope = scope;
						return draft;
					}, ctx);
					return scope;
				},
				setModelOverride: async ({ key, enabled }, ctx) => {
					const normalized = normalizeModelOverrideKey(key);
					if (!normalized) {
						throw new Error(
							"Model override must use provider/modelId format without spaces.",
						);
					}
					let next: Record<string, boolean> = {};
					await settings.update((draft) => {
						if (enabled === null) {
							delete draft.modelOverrides[normalized];
						} else {
							draft.modelOverrides[normalized] = enabled;
						}
						next = { ...draft.modelOverrides };
						return draft;
					}, ctx);
					return next;
				},
				setCells: async ({ enabled }, ctx) => {
					await settings.update((draft) => {
						draft.cells = enabled;
						return draft;
					}, ctx);
					return enabled;
				},
				setNotebook: async ({ enabled }, ctx) => {
					await settings.update((draft) => {
						draft.notebook = enabled;
						return draft;
					}, ctx);
					return enabled;
				},
				setAllowShell: async ({ enabled }, ctx) => {
					await settings.update((draft) => {
						draft.allowShell = enabled;
						return draft;
					}, ctx);
					return enabled;
				},
			};
		},
	});
});
