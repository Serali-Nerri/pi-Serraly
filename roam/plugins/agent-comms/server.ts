// Server facet of howaboua.comms: registers `CommsSettingsKind` backed by `commsPlugin.thingValue`.

import { defineFacet, obj, type Static } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	COMMS_SWITCHES,
	CommsSettingsKind,
	type CommsSwitch,
	CommsDisabled,
	type CommsValues,
	COMMS_FIELDS,
	RECOMMENDED,
} from "./contract.ts";
import { commsPlugin } from "./plugin.ts";

const Settings = obj({ disabled: CommsDisabled, ...COMMS_FIELDS });
const defaults: Static<typeof Settings> = {
	disabled: [],
	...RECOMMENDED,
};

const CommsSettingsValue = commsPlugin.thingValue(CommsSettingsKind, "values", {
	version: 3,
	schema: Settings,
	empty: defaults,
	// Version 1 shipped with two fingerprints. Preserve every supplied option
	// from either shape; Chord validates the migrated document against Settings.
	migrate(old, from) {
		if (
			(from !== 1 && from !== 2) ||
			!old ||
			typeof old !== "object" ||
			Array.isArray(old)
		)
			throw new Error("Invalid Comms settings migration");
		return {
			...defaults,
			...old,
			...(old["newWindowRequests"] === "pi-limits"
				? { newWindowRequests: "off" as const }
				: {}),
		};
	},
});

const inOrder = (names: readonly string[]): CommsSwitch[] =>
	COMMS_SWITCHES.filter((name) => names.includes(name));

export default defineFacet((host) => {
	thingServer(host, CommsSettingsKind, {
		values: [CommsSettingsValue],
		implement: ({ thing, self }) => {
			const stored = CommsSettingsValue.at(self, thing);
			return {
				disabled: () =>
					self.derive([stored.value], ([{ disabled }]) => inOrder(disabled)),
				taskBoundaryReminderTokens: () =>
					self.derive(
						[stored.value],
						([{ taskBoundaryReminderTokens }]) => taskBoundaryReminderTokens,
					),
				idleRolloverMinutes: () =>
					self.derive(
						[stored.value],
						([{ idleRolloverMinutes }]) => idleRolloverMinutes,
					),
				rolloverTail: () =>
					self.derive([stored.value], ([s]) => s.rolloverTail),
				newWindowRequests: () =>
					self.derive([stored.value], ([s]) => s.newWindowRequests),
				normalCompaction: () =>
					self.derive([stored.value], ([s]) => s.normalCompaction),
				taskCompletionRollover: () =>
					self.derive([stored.value], ([s]) => s.taskCompletionRollover),
				rankedHistorySearch: () =>
					self.derive([stored.value], ([s]) => s.rankedHistorySearch),
				noteSaveMarkers: () =>
					self.derive([stored.value], ([s]) => s.noteSaveMarkers),
				shareSubagentContext: () =>
					self.derive([stored.value], ([s]) => s.shareSubagentContext),
				switchTool: async ({ tool, on }, ctx) => {
					let written: CommsSwitch[] = [];
					await stored.update((current) => {
						const off = inOrder(current.disabled);
						written = inOrder(
							on ? off.filter((name) => name !== tool) : [...off, tool],
						);
						current.disabled = [...written];
						return current;
					}, ctx);
					return written;
				},
				configure: async (change, ctx) => {
					let result: CommsValues;
					await stored.update((current) => {
						const { disabled, ...values } = current;
						result = { ...values, ...change };
						return { disabled, ...result };
					}, ctx);
					return result!;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			await CommsSettingsValue.start(
				thing,
				{ ...defaults, ...input, disabled: inOrder(input.disabled ?? []) },
				ctx,
			);
		},
	});
});
