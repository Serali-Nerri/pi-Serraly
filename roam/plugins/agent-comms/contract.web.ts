// Comms side pane tokens and routes.

import { plugin, type RouteShape } from "@earendil-works/pi-roam/v1/web";

const commsWeb = plugin("howaboua.comms");

export type BoardSpot = { readonly thread?: string };
export const BoardPane = commsWeb.sidePart<BoardSpot>("board");
export const boardRoute: RouteShape<BoardSpot> = {
	parse: ([thread, ...rest]) =>
		rest.length || (thread && !/^[a-f0-9-]{36}$/.test(thread))
			? undefined
			: { value: thread ? { thread } : {}, inner: [] },
	format: ({ thread }) => (thread ? [thread] : []),
};

/** Route shape for `NotesPane`: optional virtual note path segments under `/notes/`. */
export type NotesSpot = {
	readonly path?: string;
};

/** Route shape for `NotesPane`. */
export const notesRoute: RouteShape<NotesSpot> = {
	parse: (segments) => {
		if (segments.length === 0) return { value: {}, inner: [] };
		const decoded: string[] = [];
		for (const segment of segments) {
			try {
				const part = decodeURIComponent(segment);
				if (!part || part === "." || part === "..") return undefined;
				decoded.push(part);
			} catch {
				return undefined;
			}
		}
		return { value: { path: `/notes/${decoded.join("/")}` }, inner: [] };
	},
	format: (spot) => {
		if (!spot.path) return [];
		const rel = spot.path.startsWith("/notes/")
			? spot.path.slice("/notes/".length)
			: spot.path.replace(/^\/+/, "");
		return rel.split("/").filter(Boolean).map(encodeURIComponent);
	},
};

/** Side pane token for the virtual Notes viewer/editor. */
export const NotesPane = commsWeb.sidePart<NotesSpot>("notes");

/** Tabs of the Swarm viewer side pane. */
export type SwarmTab = "overview" | "board" | "members" | "graph";

/** Route shape for `SwarmPane`. */
export type SwarmSpot = {
	readonly tab?: SwarmTab;
};

const SWARM_TABS = new Set<string>(["overview", "board", "members", "graph"]);

/** Route shape for `SwarmPane`. */
export const swarmRoute: RouteShape<SwarmSpot> = {
	parse: (segments) => {
		const [tab] = segments;
		if (tab === undefined || !SWARM_TABS.has(tab))
			return { value: {}, inner: [] };
		return { value: { tab: tab as SwarmTab }, inner: [] };
	},
	format: (spot) => (spot.tab ? [spot.tab] : []),
};

/** Side pane token for the Swarm viewer. */
export const SwarmPane = commsWeb.sidePart<SwarmSpot>("swarm");
