import {
	BACKGROUND_CONTEXT,
	type FacetSelf,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	Components,
	componentOf,
	DraftIcon,
	plugin,
	useHeld,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import {
	AnswerFoot,
	type AnswerFootProps,
	composerPart,
	type SessionPartProps,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useSyncExternalStore } from "react";
import { CommsSession } from "../contract.ts";
import { messages } from "../messages.ts";
import { commsPlugin } from "../plugin.ts";
import styles from "../notices.module.css";

// AnswerFoot has no conversation ID. The session composer supplies it once per
// conversation. Main and subagent composers can share a session area.
const markers = new Map<string, Map<string, number>>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
function publish(area: string, source: string, time: number | null) {
	const answers = markers.get(area) ?? new Map<string, number>();
	if ((answers.get(source) ?? null) === time) return;
	if (time === null) answers.delete(source);
	else answers.set(source, time);
	if (answers.size) markers.set(area, answers);
	else markers.delete(area);
	for (const listener of listeners) listener();
}
const fields = ["revision"] as const;
function MarkerSource({
	session,
	conversation,
	area,
}: SessionPartProps & { area: string }) {
	const hold = useHeld(CommsSession, { session }, fields);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	const revision = useWatch(read?.revision);
	const source = JSON.stringify([session, conversation]);
	useEffect(() => () => publish(area, source, null), [area, source, read]);
	useEffect(() => {
		if (!read || revision === undefined) return;
		const controller = new AbortController();
		const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
		void read.savedAnswerTime({ conversation }, ctx).then(
			(time) => {
				if (!controller.signal.aborted) publish(area, source, time);
			},
			() => {
				if (!controller.signal.aborted) publish(area, source, null);
			},
		);
		return () => controller.abort();
	}, [area, conversation, read, revision, source]);
	return null;
}
// AnswerFoot accepts one replacement. Let Reactions add its action to our row
// when installed, leaving the built-in pieces untouched otherwise.
const ReactionAction =
	plugin("howaboua.reactions").component<Pick<AnswerFootProps, "time">>(
		"answer-action",
	);
function SavedAnswerFoot(props: AnswerFootProps) {
	const area = useSessionSide()?.area;
	const { t } = useMessages(messages);
	const saved = useSyncExternalStore(
		subscribe,
		() =>
			!!area &&
			!!props.time &&
			[...(markers.get(area)?.values() ?? [])].includes(
				Date.parse(props.time.dateTime),
			),
	);
	const label = t("notesSaved");
	return (
		<props.BuiltIn
			{...props}
			quoteButton={
				<>
					{props.quoteButton}
					<ReactionAction time={props.time} />
				</>
			}
			timeNode={
				saved ? (
					<>
						{props.timeNode}
						<span className={styles["saved"]} title={label}>
							<DraftIcon />
							<span className={styles["srOnly"]}>{label}</span>
						</span>
					</>
				) : (
					props.timeNode
				)
			}
		/>
	);
}
export function registerSaveMarker(self: FacetSelf) {
	self.contribute(Components, [
		componentOf(AnswerFoot, SavedAnswerFoot, { replaces: true }),
	]);
	composerPart(self, {
		slot: "below",
		part: commsPlugin.id("note-save-marker"),
		component: function Source({ where }) {
			const area = useSessionSide()?.area;
			return area && where.session && where.conversation ? (
				<MarkerSource
					area={area}
					session={where.session}
					conversation={where.conversation}
				/>
			) : null;
		},
	});
}
