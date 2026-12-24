// Comms settings, session panes, /swarm completion and translations.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import {
	DraftIcon,
	GroupIcon,
	ForumIcon,
	thingPage,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
	composerPart,
	entryRenderer,
	SessionParts,
	sidePart,
	type TextSourceProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { CommsSettingsKind } from "./contract.ts";
import {
	NotesPane,
	BoardPane,
	boardRoute,
	notesRoute,
	SwarmPane,
	swarmRoute,
} from "./contract.web.ts";
import { messages } from "./messages.ts";
import { BoardPaneView } from "./board/board-pane.tsx";
import { NotesPaneView } from "./notes/notes-pane.tsx";
import {
	AdvisoryEntry,
	BoardNoticeEntry,
	type BoardNoticePost,
	BoardWakeEntry,
	CheckpointRequestEntry,
	WindowEntry,
} from "./notices.ts";
import styles from "./notices.module.css";
import { commsPlugin } from "./plugin.ts";
import { CommsSettingsMake, CommsSettingsPanel } from "./settings.tsx";
import { SwarmPaneView } from "./swarm/swarm-pane.tsx";
import { registerSaveMarker } from "./notes/save-marker.tsx";

export default defineFacet((_host, self) => {
	registerSaveMarker(self);
	entryRenderer(self, WindowEntry, function WindowNotice({ entry, committed }) {
		const { t } = useMessages(messages);
		// Every conversation starts in window 1. Only a fresh one is news.
		if (entry.data.number <= 1) return null;
		const content = committed?.model?.[0]?.content;
		return (
			<details className={styles["notice"]}>
				<summary>{t("windowNotice", entry.data.number)}</summary>
				{typeof content === "string" && content}
			</details>
		);
	});
	entryRenderer(self, AdvisoryEntry, function CheckpointNotice({ committed }) {
		const { t } = useMessages(messages);
		const content = committed?.model?.[0]?.content;
		return (
			<details className={styles["notice"]}>
				<summary>{t("checkpointNotice")}</summary>
				{typeof content === "string" && content}
			</details>
		);
	});
	entryRenderer(
		self,
		CheckpointRequestEntry,
		function CheckpointRequest({ entry }) {
			const { t } = useMessages(messages);
			return (
				<span className={styles["notice"]}>
					{[t("checkpointRequest"), entry.data.instructions]
						.filter(Boolean)
						.join(" · ")}
				</span>
			);
		},
	);
	entryRenderer(self, BoardNoticeEntry, ({ entry }) => (
		<BoardPosts posts={entry.data?.posts ?? []} />
	));
	entryRenderer(self, BoardWakeEntry, ({ entry }) => (
		<BoardPosts posts={entry.data.posts} />
	));
	thingPage(self, CommsSettingsKind, {
		title: messages.message("kindTitle"),
		icon: ForumIcon,
		views: [],
		configuration: true,
		make: { component: CommsSettingsMake },
		settings: { component: CommsSettingsPanel },
		hiddenLine: messages.message("hiddenLine"),
	});

	self.contribute(SessionParts, [
		sidePart({
			token: BoardPane,
			title: messages.message("tabBoard"),
			icon: ForumIcon,
			component: BoardPaneView,
			route: boardRoute,
			opens: "menu",
			tabs: "one",
			keepMounted: true,
		}),
		sidePart({
			token: NotesPane,
			title: messages.message("notesTitle"),
			icon: DraftIcon,
			component: NotesPaneView,
			route: notesRoute,
			opens: "menu",
			tabs: "one",
			keepMounted: true,
		}),
		sidePart({
			token: SwarmPane,
			title: messages.message("swarmTitle"),
			icon: GroupIcon,
			component: SwarmPaneView,
			route: swarmRoute,
			opens: "menu",
			tabs: "one",
			keepMounted: true,
		}),
	]);

	composerPart(self, {
		slot: "suggestions",
		part: commsPlugin.id("swarm-command"),
		trigger: { character: "/", position: "start" },
		completes: {
			kind: "text",
			title: messages.message("slashTitle"),
			source: SwarmSlashSource,
		},
	});

	self.contribute(Translations, messages.translations);
});

function BoardPosts({ posts }: { readonly posts: readonly BoardNoticePost[] }) {
	const { t } = useMessages(messages);
	const summary = [
		t("boardNotice"),
		...new Set(posts.map((post) => post.author + " in #" + post.channel)),
	].join(" · ");
	if (!posts.length)
		return <span className={styles["notice"]}>{t("boardNotice")}</span>;
	return (
		<details className={styles["notice"]}>
			<summary>{summary}</summary>
			{posts.map((post, at) => (
				<p key={at}>{post.preview}</p>
			))}
		</details>
	);
}

function SwarmSlashSource({ query, report }: TextSourceProps) {
	const { t } = useMessages(messages);
	const hint = t("swarmSlashHint");
	useEffect(() => {
		const score = rankLabel(query, "swarm");
		const items =
			score > 0
				? [{ key: "swarm", label: "swarm", hint, score, insert: "/swarm " }]
				: [];
		report({ query, items, done: true });
	}, [query, report, hint]);
	return null;
}
