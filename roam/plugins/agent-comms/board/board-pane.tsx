import { IconButton } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT as ctx,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ArrowBackIcon,
	ChatBubbleIcon,
	ErrorLine,
	InboxIcon,
	KeepIcon,
	VisibilityIcon,
	VisibilityOffIcon,
	RefreshIcon,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { CommsSession, type BoardSnapshot } from "../contract.ts";
import type { BoardSpot } from "../contract.web.ts";
import { messages } from "../messages.ts";
import { BoardFeed, Timestamp } from "./board-feed.tsx";
import { Composer } from "./board-composer.tsx";
import css from "./board.module.css";

const WATCH = ["revision"] as const;
type Props = SidePartProps<BoardSpot>;

export function BoardPaneView(props: Props) {
	return <Board key={props.session} {...props} />;
}

function Board({ session, route }: Props) {
	const { t } = useMessages(messages);
	const hold = useHeld(CommsSession, { session }, WATCH);
	const can = hold.kind === "ready" ? hold.held.can : undefined;
	const read = can?.read;
	const send = can?.send;
	const configure = can?.configure;
	const revision = hold.kind === "ready" ? hold.held.data.revision : undefined;
	const { thread } = route.value;
	const [snapshot, setSnapshot] = useState<{
		thread: string | undefined;
		board: BoardSnapshot;
	}>();
	const [error, setError] = useState<string>();
	const [loadError, setLoadError] = useState<string>();
	const [channel, setChannel] = useState("");
	const [filter, setFilter] = useState<"all" | "following" | "unread">("all");
	const [creating, create] = useState(false);
	const [busy, setBusy] = useState(false);
	const board =
		read && snapshot?.thread === thread ? snapshot?.board : undefined;
	const active = board?.threads.find((row) => row.id === thread);
	const selected = board?.channels.find((c) => c.name === channel);
	const following = active?.following ?? selected?.following;
	const followLabel = t(following ? "unfollow" : "follow");

	useEffect(() => {
		if (!read || revision === undefined || loadError) return;
		const controller = new AbortController();
		void read
			.boardSnapshot(
				thread ? { thread } : {},
				withAbortSignal(controller.signal, ctx),
			)
			.then((next) => {
				if (!controller.signal.aborted) setSnapshot({ thread, board: next });
			})
			.catch((e: unknown) => {
				if (!controller.signal.aborted) setLoadError(String(e));
			});
		return () => controller.abort();
	}, [read, revision, thread, loadError]);

	async function run(work: () => Promise<unknown>) {
		if (busy) return false;
		setBusy(true);
		setError(undefined);
		try {
			await work();
			return true;
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
			return false;
		} finally {
			setBusy(false);
		}
	}

	const back = () => {
		create(false);
		route.replace({});
		setError(undefined);
		setLoadError(undefined);
	};
	const headline = thread || creating;
	if (!read)
		return hold.kind === "loading" ? null : (
			<ErrorLine text={t("boardUnavailable")} />
		);
	return (
		<section className={css["pane"]} data-comms-board="" data-main-foot="">
			<div className={css["tools"]}>
				{headline ? (
					<>
						<IconButton
							title={t("back")}
							aria-label={t("back")}
							disabled={busy}
							onClick={back}
						>
							<ArrowBackIcon />
						</IconButton>
						<strong>
							{thread
								? active
									? "#" + active.channel
									: t("tabBoard")
								: t("newThread")}
						</strong>
						{active ? (
							<span className={css["status"]}>{t(active.status)}</span>
						) : null}
					</>
				) : (
					<>
						<select
							aria-label={t("channel")}
							value={channel}
							onChange={(e) => setChannel(e.target.value)}
						>
							<option value="">{t("channels")}</option>
							{board?.channels.map((c) => (
								<option key={c.name} value={c.name}>
									#{c.name}
								</option>
							))}
						</select>
						{(["unread", "following"] as const).map((mode) => (
							<IconButton
								key={mode}
								title={t(mode)}
								aria-label={t(mode)}
								aria-pressed={filter === mode}
								onClick={() => setFilter(mode === filter ? "all" : mode)}
							>
								{mode === "unread" ? <InboxIcon /> : <KeepIcon />}
							</IconButton>
						))}
						{send ? (
							<IconButton
								title={t("newThread")}
								aria-label={t("newThread")}
								onClick={() => create(true)}
							>
								<AddIcon />
							</IconButton>
						) : null}
					</>
				)}
				{!creating && send && following !== undefined && (active || !thread) ? (
					<IconButton
						title={followLabel}
						aria-label={followLabel}
						aria-pressed={following}
						disabled={busy}
						onClick={() =>
							void run(() =>
								send.followBoard(
									{
										target: thread ? { thread } : { channel },
										enabled: !following,
									},
									ctx,
								),
							)
						}
					>
						{following ? <VisibilityIcon /> : <VisibilityOffIcon />}
					</IconButton>
				) : null}
			</div>
			{error || loadError ? (
				<div className={css["tools"]}>
					<ErrorLine text={error ?? loadError ?? ""} />
					<IconButton
						title={t("refresh")}
						aria-label={t("refresh")}
						onClick={() => {
							setError(undefined);
							setLoadError(undefined);
						}}
					>
						<RefreshIcon />
					</IconButton>
				</div>
			) : null}
			{board && !thread && !creating ? (
				<Threads
					board={board}
					channel={channel}
					filter={filter}
					open={(id) => route.go({ thread: id })}
				/>
			) : null}
			{board && thread ? (
				active ? (
					<BoardFeed
						key={thread}
						board={board}
						seen={
							active.unread
								? (seq) => {
										void read
											.boardSeen({ thread, seq }, ctx)
											.catch((e: unknown) => setError(String(e)));
									}
								: undefined
						}
					/>
				) : (
					<p>{t("missingThread")}</p>
				)
			) : null}
			{board && send && (active || (creating && !thread)) ? (
				<Composer
					key={"composer:" + (thread ?? "new")}
					board={board}
					current={channel}
					active={active}
					busy={busy}
					editor={!!configure}
					commit={async (action, text, name) =>
						run(async () => {
							if (action !== "reply") {
								if (!configure || !thread)
									throw new Error(t("boardUnavailable"));
								await configure.changeBoardStatus(
									{ thread, status: action, text },
									ctx,
								);
							} else {
								const posted = await send.publishBoard(
									{ target: thread ? { thread } : { channel: name }, text },
									ctx,
								);
								if (!thread) {
									setChannel(name);
									create(false);
									route.go({ thread: posted.thread });
								}
							}
						})
					}
				/>
			) : null}
		</section>
	);
}

function Threads({
	board,
	channel,
	filter,
	open,
}: {
	board: BoardSnapshot;
	channel: string;
	filter: string;
	open: (id: string) => void;
}) {
	const { t } = useMessages(messages);
	const followed = new Set(
		board.channels.filter((c) => c.following).map((c) => c.name),
	);
	const rows = board.threads.filter(
		(row) =>
			(!channel || row.channel === channel) &&
			(filter === "all" ||
				(filter === "unread"
					? row.unread
					: row.following || followed.has(row.channel))),
	);
	return (
		<div className={css["scroll"]}>
			{rows.length ? (
				rows.map((row) => (
					<button
						className={css["thread"]}
						key={row.id}
						onClick={() => open(row.id)}
					>
						<span className={css["byline"]}>
							<strong>
								{channel ? row.participants.join(", ") : "#" + row.channel}
							</strong>
							{row.following ? <KeepIcon /> : null}
							{row.status !== "open" ? (
								<span className={css["status"]}>{t(row.status)}</span>
							) : null}
							<Timestamp at={row.lastAt} />
						</span>
						<span className={css["preview"]}>{row.preview}</span>
						<span className={css["byline"]}>
							{!channel ? <span>{row.participants.join(", ")}</span> : null}
							<ChatBubbleIcon />
							{t("replies", row.replies)}
							{row.unread ? (
								<strong className={css["unread"]}>
									{t("unread")} · {row.unread}
								</strong>
							) : null}
						</span>
					</button>
				))
			) : (
				<p>{t("noPosts")}</p>
			)}
		</div>
	);
}
