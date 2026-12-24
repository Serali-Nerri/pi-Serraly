import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

export interface RecommendedChange {
	label: string;
	from: string;
	to: string;
}

export const onOff = (value: boolean) => (value ? "on" : "off");

/** Only what would actually change. */
export function change(
	label: string,
	from: string,
	to: string,
): RecommendedChange[] {
	return from === to ? [] : [{ label, from, to }];
}

/** Lists what the recommended settings change here and asks before anything is saved. */
export async function confirmRecommended(
	ctx: ExtensionCommandContext,
	changes: readonly RecommendedChange[],
): Promise<boolean> {
	if (!changes.length) {
		ctx.ui.notify("You already use the recommended settings.", "info");
		return false;
	}
	const list = changes
		.map(({ label, from, to }) => `${label}: ${from} → ${to}`)
		.join("\n");
	if (!ctx.hasUI) {
		ctx.ui.notify(`Run this in the terminal to change:\n${list}`, "info");
		return false;
	}
	return ctx.ui.confirm("Use the recommended settings?", list);
}
