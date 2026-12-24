// Plugin identity helper for howaboua.github-watch.

import { type contribute, plugin } from "@earendil-works/pi-roam/v1";

export type RoamFacetHost = Parameters<typeof contribute>[0];

export const githubWatchPlugin = plugin("howaboua.github-watch");
type WatchValue = ReturnType<typeof githubWatchPlugin.thingValue>;
export type RoamContext = Parameters<WatchValue["start"]>[2];

export const WatchNotice = githubWatchPlugin.entry<{ summary: string }>(
	"notice",
);
