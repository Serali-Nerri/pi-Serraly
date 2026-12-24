// GitHub Watch settings and session pane.

import { Button, Stack } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	InputRow,
	plugin,
	RowList,
	SwitchRow,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useMessages,
	useWatch,
	ValueRow,
	VisibilityIcon,
} from "@earendil-works/pi-roam/v1/web";
import {
	entryRenderer,
	SessionParts,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { DEFAULT_GH_HOST, GitHubWatchSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { WatchNotice } from "./plugin.ts";
import { WatchPane } from "./pane/watch-pane.tsx";
import styles from "./pane/watch.module.css";

export default defineFacet((_host, self) => {
	entryRenderer(self, WatchNotice, function Notice({ entry }) {
		return <span className={styles["notice"]}>{entry.data.summary}</span>;
	});
	self.contribute(SessionParts, [
		sidePart({
			token: plugin("howaboua.github-watch").sidePart<undefined>("pane"),
			title: messages.message("paneTitle"),
			icon: VisibilityIcon,
			component: WatchPane,
		}),
	]);
	thingPage(self, GitHubWatchSettingsKind, {
		title: messages.message("kindTitle"),
		icon: VisibilityIcon,
		views: [],
		configuration: true,
		settings: { component: GitHubWatchSettings },
	});
	self.contribute(Translations, messages.translations);
});

function useDraft(saved: string) {
	const [draft, setDraft] = useState({ saved, value: saved });
	if (draft.saved !== saved) setDraft({ saved, value: saved });
	return [draft.value, (value: string) => setDraft({ saved, value })] as const;
}

function GitHubWatchSettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof GitHubWatchSettingsKind>) {
	const { t } = useMessages(messages);
	const readable = held.can.configure;
	const configure = readOnly ? undefined : readable;
	const enabled = useWatch(readable?.enabled);
	const webhook = useWatch(readable?.webhookConfigured);
	const repoFilter = useWatch(readable?.repoFilter);
	const ghHost = useWatch(readable?.ghHost);
	const action = useAction(held);

	const [filterDraft, setFilterDraft] = useDraft(repoFilter ?? "");
	const [hostDraft, setHostDraft] = useDraft(ghHost ?? DEFAULT_GH_HOST);
	if (enabled === undefined) return null;
	const save = () => {
		if (!configure) return;
		void action.run((ctx) =>
			configure.setConfig(
				{
					repoFilter: filterDraft.trim(),
					ghHost: hostDraft.trim() || DEFAULT_GH_HOST,
				},
				ctx,
			),
		);
	};

	const dirty =
		filterDraft !== (repoFilter ?? "") ||
		hostDraft !== (ghHost ?? DEFAULT_GH_HOST);
	return (
		<Stack gap="small">
			<RowList>
				<SwitchRow
					checked={enabled}
					description={t("enabledLine")}
					label={t("enabled")}
					{...(configure && {
						onChange: (next) =>
							void action.run((ctx) =>
								configure.setEnabled({ enabled: next }, ctx),
							),
					})}
				/>
				{configure ? (
					<>
						<InputRow
							label={t("repoFilter")}
							onChange={setFilterDraft}
							onSubmit={save}
							placeholder="owner/repo, org/other"
							value={filterDraft}
						/>
						<InputRow
							label={t("ghHost")}
							onChange={setHostDraft}
							onSubmit={save}
							placeholder={DEFAULT_GH_HOST}
							value={hostDraft}
						/>
					</>
				) : (
					<>
						<ValueRow label={t("repoFilter")} value={repoFilter || "—"} />
						<ValueRow label={t("ghHost")} value={ghHost ?? DEFAULT_GH_HOST} />
					</>
				)}
				{ghHost === DEFAULT_GH_HOST && webhook !== undefined && (
					<ValueRow
						label={t("webhook")}
						value={t(webhook ? "configured" : "off")}
					/>
				)}
			</RowList>
			{configure && dirty ? (
				<Button density="compact" disabled={action.pending} onClick={save}>
					{t("save")}
				</Button>
			) : null}
			{action.error !== undefined && <ErrorLine text={action.error} />}
		</Stack>
	);
}
