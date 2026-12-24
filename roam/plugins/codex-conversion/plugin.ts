// Plugin identity helper for howaboua.pcc.

import { type contribute, plugin } from "@earendil-works/pi-roam/v1";

export type RoamFacetHost = Parameters<typeof contribute>[0];

export const pccPlugin = plugin("howaboua.pcc");

export const ShellCompletion = pccPlugin.entry<{
	exitCode: number | null;
	output: string;
}>("shell-completion");
