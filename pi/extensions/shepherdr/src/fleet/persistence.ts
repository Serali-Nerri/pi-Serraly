import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { LOCAL_MACHINE } from "./machine.js";
export const MONITOR_STATE_TYPE = "herdr-agents-monitor-state";

export function savedAgents(
	ctx: ExtensionContext,
	localCoreId?: string,
): { agents: unknown[]; serialized?: string } {
	let latest: unknown[] = [];
	let latestData: unknown;
	let savedCoreId: unknown;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "custom" || entry.customType !== MONITOR_STATE_TYPE)
			continue;
		const data = entry.data as {
			version?: unknown;
			agents?: unknown;
			localCoreId?: unknown;
		};
		if (Array.isArray(data?.agents)) {
			latest = data.agents;
			latestData = entry.data;
			savedCoreId = data.localCoreId;
		}
	}
	if (savedCoreId === localCoreId)
		return {
			agents: latest,
			...(latestData !== undefined
				? { serialized: JSON.stringify(latestData) }
				: {}),
		};
	const retained = latest.filter(
		(value) =>
			typeof value === "object" &&
			value !== null &&
			"machine" in value &&
			typeof value.machine === "string" &&
			value.machine !== LOCAL_MACHINE,
	);
	if (retained.length !== latest.length)
		ctx.ui.notify(
			"Ignored saved local agent watches from another Core; watch them again in this session.",
			"warning",
		);
	return { agents: retained };
}

export function groupSaved(values: unknown[]): Map<string, unknown[]> {
	const grouped = new Map<string, unknown[]>();
	for (const value of values) {
		const machine =
			typeof value === "object" &&
			value !== null &&
			"machine" in value &&
			typeof value.machine === "string"
				? value.machine
				: LOCAL_MACHINE;
		const records = grouped.get(machine) ?? [];
		records.push(value);
		grouped.set(machine, records);
	}
	return grouped;
}
