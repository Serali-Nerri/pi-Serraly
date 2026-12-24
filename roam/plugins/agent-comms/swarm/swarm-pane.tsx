// Theme-respecting Swarm viewer pane inspired by Antigravity swarm_board:
// sticky header, underline tabs (Overview / Board / Members / Graph), outcome-grouped Overview,
// grouped Board feed with #seq jumps and @mention pills, Members with open-conversation, and Graph replay.

import { Button, IconButton } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	ErrorLine,
	OpenInNewIcon,
	RefreshIcon,
	StopCircleIcon,
	useHeld,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import {
	type SidePartProps,
	useOpenConversation,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	Fragment,
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import styles from "../comms.module.css";
import {
	CommsSession,
	type SwarmSnapshot,
	type SwarmSnapshotMember,
	type SwarmSnapshotPost,
} from "../contract.ts";
import type { SwarmSpot, SwarmTab } from "../contract.web.ts";
import { messages } from "../messages.ts";
import { SwarmGraphView } from "./swarm-graph.tsx";

const COMMS_READ = ["revision", "swarmActive"] as const;
const NO_CONV_READ = [] as const;
const LONG_POST_CHARS = 500;

/** Swarm side pane component. */
export function SwarmPaneView({
	session,
	conversation,
	route,
}: SidePartProps<SwarmSpot>) {
	const { t } = useMessages(messages);
	const openConversation = useOpenConversation();
	const hold = useHeld(CommsSession, { session }, COMMS_READ);
	const convHold = useHeld(
		AgentConversation,
		{ session, conversation },
		NO_CONV_READ,
	);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	const send = hold.kind === "ready" ? hold.held.can.send : undefined;
	const submit =
		convHold.kind === "ready" ? convHold.held.can.send?.submit : undefined;
	const revision = useWatch(read?.revision);

	const [snapshot, setSnapshot] = useState<SwarmSnapshot | null>(null);
	const [tab, setTab] = useState<SwarmTab>(route.value.tab ?? "overview");
	const [error, setError] = useState<string>();
	const [reloadKey, setReloadKey] = useState(0);
	const [startTitle, setStartTitle] = useState("");
	const [startTask, setStartTask] = useState("");
	const [highlightedSeq, setHighlightedSeq] = useState<number>();

	// Board tab state
	const [search, setSearch] = useState("");
	const [authorFilter, setAuthorFilter] = useState<string>();
	const [follow, setFollow] = useState(true);
	const [boardDraft, setBoardDraft] = useState("");
	const [expandedSeqs, setExpandedSeqs] = useState<ReadonlySet<number>>(
		() => new Set(),
	);
	const feedRef = useRef<HTMLDivElement>(null);

	// Members tab state
	const [showKilled, setShowKilled] = useState(false);

	useEffect(() => {
		if (!read) return;
		if (revision === -1 || reloadKey === -1) return;
		let cancelled = false;
		const controller = new AbortController();
		const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
		void read
			.swarmSnapshot({ conversation }, ctx)
			.then((next) => {
				if (!cancelled) setSnapshot(next);
			})
			.catch((err: unknown) => {
				if (!cancelled)
					setError(err instanceof Error ? err.message : String(err));
			});
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [read, conversation, revision, reloadKey]);

	const jumpToSeq = useCallback((seq: number) => {
		setTab("board");
		setFollow(false);
		setHighlightedSeq(seq);
	}, []);

	useEffect(() => {
		if (highlightedSeq === undefined || tab !== "board") return;
		const el = feedRef.current?.querySelector(`[data-seq="${highlightedSeq}"]`);
		el?.scrollIntoView({ block: "center", behavior: "smooth" });
		const timer = setTimeout(() => setHighlightedSeq(undefined), 2000);
		return () => clearTimeout(timer);
	}, [highlightedSeq, tab]);

	const handleStart = useCallback(async () => {
		if (!send || !startTask.trim()) return;
		setError(undefined);
		try {
			const snap = await send.startSwarm(
				{
					conversation,
					title: startTitle.trim() || "Swarm",
					task: startTask.trim(),
				},
				BACKGROUND_CONTEXT,
			);
			setSnapshot(snap);
			setStartTitle("");
			setStartTask("");
			setTab("overview");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [send, conversation, startTitle, startTask]);

	const handleStop = useCallback(async () => {
		if (!send) return;
		setError(undefined);
		try {
			await send.stopSwarm({ conversation }, BACKGROUND_CONTEXT);
			setReloadKey((k) => k + 1);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [send, conversation]);

	const handlePost = useCallback(async () => {
		if (!send || !boardDraft.trim()) return;
		setError(undefined);
		try {
			await send.postBoard(
				{ conversation, text: boardDraft.trim() },
				BACKGROUND_CONTEXT,
			);
			setBoardDraft("");
			setFollow(true);
			setReloadKey((k) => k + 1);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [send, conversation, boardDraft]);

	const quoteToAgent = useCallback(
		async (post: SwarmSnapshotPost) => {
			if (!submit) return;
			try {
				await submit(
					{
						parts: [
							`From swarm board #${post.seq} (${post.author}):\n> ${post.text.replaceAll("\n", "\n> ")}`,
						],
						whenBusy: "followUp",
						requestId: `swarm-quote:${post.seq}:${Date.now()}`,
					},
					BACKGROUND_CONTEXT,
				);
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			}
		},
		[submit],
	);

	useEffect(() => {
		if (tab === "board" && follow && feedRef.current) {
			feedRef.current.scrollTop = feedRef.current.scrollHeight;
		}
	}, [tab, follow]);

	if (!snapshot) {
		return (
			<div className={styles["pane"]} data-swarm-empty-state="">
				<div className={styles["emptyState"]}>
					<div className={styles["headerTitle"]} data-swarm-empty-title="">
						{t("noSwarm")}
					</div>
					{error ? <ErrorLine text={error} /> : null}
					{send ? (
						<div className={styles["startForm"]}>
							<input
								className={styles["searchInput"]}
								onChange={(e) => setStartTitle(e.target.value)}
								placeholder={t("swarmNamePlaceholder")}
								value={startTitle}
							/>
							<textarea
								className={styles["editorArea"]}
								onChange={(e) => setStartTask(e.target.value)}
								placeholder={t("swarmTaskPlaceholder")}
								style={{ minHeight: 80 }}
								value={startTask}
							/>
							<Button
								disabled={!startTask.trim()}
								onClick={() => void handleStart()}
							>
								{t("startSwarm")}
							</Button>
						</div>
					) : null}
				</div>
			</div>
		);
	}

	const killedMembers = snapshot.members.filter((m) => m.status === "killed");
	const attentionCount = snapshot.overview.attention.length;

	const filteredPosts = snapshot.posts.filter((post) => {
		if (authorFilter && post.author !== authorFilter) return false;
		const needle = search.trim().toLowerCase();
		if (
			needle &&
			!post.text.toLowerCase().includes(needle) &&
			!post.author.toLowerCase().includes(needle)
		) {
			return false;
		}
		return true;
	});

	const groupedPosts = groupConsecutivePosts(filteredPosts);
	const memberNames = snapshot.members.map((m) => m.name);
	const ownMember = snapshot.members.find(
		(m) => m.conversation === conversation,
	);

	const visibleMembers = showKilled
		? snapshot.members
		: snapshot.members.filter((m) => m.status !== "killed");

	return (
		<div className={styles["pane"]} data-swarm-board="">
			<div className={styles["header"]}>
				<span className={styles["headerTitle"]} data-swarm-title="">
					{snapshot.swarm.title}
				</span>
				<span className={styles["liveBadge"]} data-swarm-live="">
					<span
						className={`${styles["dot"]} ${snapshot.swarm.active ? styles["dotWorking"] : styles["dotKilled"]}`}
					/>
					{snapshot.swarm.active ? t("live") : t("stopped")}
				</span>
				<span className={styles["spacer"]} />
				<IconButton
					aria-label={t("refresh")}
					onClick={() => setReloadKey((k) => k + 1)}
					title={t("refresh")}
				>
					<RefreshIcon />
				</IconButton>
				{snapshot.swarm.active && send ? (
					<IconButton
						aria-label={t("stopSwarm")}
						onClick={() => void handleStop()}
						title={t("stopSwarm")}
					>
						<StopCircleIcon />
					</IconButton>
				) : null}
			</div>

			<div className={styles["tabs"]} data-swarm-tabs="" role="tablist">
				<TabButton
					active={tab === "overview"}
					{...(attentionCount > 0 && {
						badge: attentionCount,
						badgeAlert: true,
					})}
					label={t("tabOverview")}
					onClick={() => setTab("overview")}
					testId="swarm-tab-overview"
				/>
				<TabButton
					active={tab === "board"}
					badge={snapshot.posts.length}
					label={t("tabBoard")}
					onClick={() => setTab("board")}
					testId="swarm-tab-feed"
				/>
				<TabButton
					active={tab === "members"}
					badge={snapshot.members.length - killedMembers.length}
					label={t("tabMembers")}
					onClick={() => setTab("members")}
					testId="swarm-tab-members"
				/>
				<TabButton
					active={tab === "graph"}
					label={t("tabGraph")}
					onClick={() => setTab("graph")}
					testId="swarm-tab-graph"
				/>
			</div>

			{error ? <ErrorLine text={error} /> : null}

			{tab === "overview" ? (
				<div className={styles["scrollBody"]} data-swarm-overview="">
					{snapshot.overview.goal ? (
						<div className={styles["card"]}>
							<h4 className={styles["sectionTitle"]}>{t("overviewGoal")}</h4>
							<strong>{snapshot.overview.goal.title}</strong>
							<span className={styles["headerMeta"]}>
								{snapshot.overview.goal.line}
							</span>
							{snapshot.overview.headline ? (
								<span>{snapshot.overview.headline}</span>
							) : null}
						</div>
					) : null}

					{snapshot.overview.attention.length > 0 ? (
						<div className={styles["card"]} data-swarm-overview-attention="">
							<h4 className={styles["sectionTitle"]}>
								{t("overviewAttention")}
							</h4>
							{snapshot.overview.attention.map((item) => (
								<div className={styles["workstreamRow"]} key={item.id}>
									<span
										className={`${styles["dot"]} ${item.severity === "high" ? styles["dotFailed"] : styles["dotBlocked"]}`}
									/>
									<div className={styles["memberInfo"]}>
										<strong>{item.title}</strong>
										{item.why ? (
											<span className={styles["headerMeta"]}>{item.why}</span>
										) : null}
									</div>
									<span className={styles["chip"]}>{item.kind}</span>
									{item.refs.map((r, idx) =>
										r.seq ? (
											<button
												className={styles["seqPill"]}
												key={`${item.id}-${idx}`}
												onClick={() => jumpToSeq(r.seq!)}
												type="button"
											>
												#{r.seq}
											</button>
										) : null,
									)}
								</div>
							))}
						</div>
					) : null}

					{snapshot.overview.threads.length > 0 ? (
						<div className={styles["card"]}>
							<h4 className={styles["sectionTitle"]}>{t("overviewThreads")}</h4>
							{snapshot.overview.threads.map((thread) => (
								<div className={styles["card"]} key={thread.id}>
									<strong>{thread.title}</strong>
									<span className={styles["headerMeta"]}>{thread.goal}</span>
									{thread.now ? <span>{thread.now}</span> : null}
								</div>
							))}
						</div>
					) : null}

					{snapshot.overview.workstreams.length > 0 ? (
						<div className={styles["card"]} data-swarm-overview-workstreams="">
							<h4 className={styles["sectionTitle"]}>
								{t("overviewWorkstreams")}
							</h4>
							{snapshot.overview.workstreams.map((ws) => (
								<div className={styles["workstreamRow"]} key={ws.id}>
									<span
										className={`${styles["dot"]} ${workstreamDot(ws.state)}`}
									/>
									<div className={styles["memberInfo"]}>
										<span>{ws.title}</span>
										{ws.note ? (
											<span className={styles["headerMeta"]}>{ws.note}</span>
										) : null}
									</div>
									<span className={styles["chip"]}>{ws.state}</span>
									{ws.progress ? (
										<span className={styles["headerMeta"]}>
											{ws.progress.done}/{ws.progress.total}
										</span>
									) : null}
								</div>
							))}
						</div>
					) : null}

					{snapshot.overview.milestones.length > 0 ? (
						<div className={styles["card"]} data-swarm-overview-milestones="">
							<h4 className={styles["sectionTitle"]}>
								{t("overviewMilestones")}
							</h4>
							{snapshot.overview.milestones.map((m) => (
								<div key={m.id}>
									<span>{m.text}</span>{" "}
									{m.refs.map((r, idx) =>
										r.seq ? (
											<button
												className={styles["seqPill"]}
												key={`${m.id}-${idx}`}
												onClick={() => jumpToSeq(r.seq!)}
												type="button"
											>
												#{r.seq}
											</button>
										) : null,
									)}
								</div>
							))}
						</div>
					) : null}

					{snapshot.overview.risks.length > 0 ? (
						<div className={styles["card"]} data-swarm-overview-risks="">
							<h4 className={styles["sectionTitle"]}>{t("overviewRisks")}</h4>
							{snapshot.overview.risks.map((r) => (
								<div key={r.id}>{r.text}</div>
							))}
						</div>
					) : null}

					{snapshot.overview.attention.length === 0 &&
					snapshot.overview.threads.length === 0 &&
					snapshot.overview.workstreams.length === 0 ? (
						<div className={styles["emptyState"]}>{t("overviewEmpty")}</div>
					) : null}
				</div>
			) : null}

			{tab === "board" ? (
				<>
					<div className={styles["header"]} style={{ position: "static" }}>
						<input
							aria-label={t("boardSearch")}
							className={styles["searchInput"]}
							data-swarm-search=""
							onChange={(e) => setSearch(e.target.value)}
							placeholder={t("boardSearch")}
							value={search}
						/>
						{authorFilter || search ? (
							<Button
								data-swarm-clear-filters=""
								density="compact"
								hierarchy="tertiary"
								onClick={() => {
									setAuthorFilter(undefined);
									setSearch("");
								}}
							>
								{t("clearFilters")}
							</Button>
						) : null}
						<Button
							density="compact"
							hierarchy={follow ? "primary" : "secondary"}
							onClick={() => {
								setFollow(true);
								if (feedRef.current)
									feedRef.current.scrollTop = feedRef.current.scrollHeight;
							}}
						>
							{t("latest")}
						</Button>
					</div>

					<div
						className={styles["scrollBody"]}
						data-swarm-feed=""
						onScroll={(e) => {
							const el = e.currentTarget;
							const atBottom =
								el.scrollHeight - el.scrollTop - el.clientHeight < 40;
							if (!atBottom && follow) setFollow(false);
						}}
						ref={feedRef}
					>
						{groupedPosts.length === 0 ? (
							<div className={styles["emptyState"]}>{t("noPosts")}</div>
						) : null}
						{groupedPosts.map((group) => {
							const first = group[0]!;
							const mentionsYou =
								ownMember !== undefined &&
								group.some((p) => p.mentions.includes(ownMember.name));
							return (
								<div
									className={`${styles["postGroup"]} ${mentionsYou ? styles["postGroupMention"] : ""}`}
									key={first.messageId}
								>
									<div className={styles["postHeader"]}>
										<button
											className={styles["postAuthor"]}
											onClick={() =>
												setAuthorFilter((a) =>
													a === first.author ? undefined : first.author,
												)
											}
											style={{
												appearance: "none",
												border: 0,
												background: "transparent",
												padding: 0,
												cursor: "pointer",
												color: "inherit",
											}}
											type="button"
										>
											{first.author}
										</button>
										{first.mentions.length > 0 ? (
											<span className={styles["headerMeta"]}>
												→ {first.mentions.map((m) => `@${m}`).join(" ")}
											</span>
										) : null}
										<span
											className={styles["postTime"]}
											title={`#${first.seq} · ${first.createdAt}`}
										>
											#{first.seq} · {formatTime(first.createdAt)}
										</span>
									</div>
									{group.map((post) => {
										const isLong = post.text.length > LONG_POST_CHARS;
										const expanded = expandedSeqs.has(post.seq);
										const shown =
											isLong && !expanded
												? `${post.text.slice(0, LONG_POST_CHARS)}…`
												: post.text;
										return (
											<div
												className={`${styles["postBody"]} ${highlightedSeq === post.seq ? styles["postHighlight"] : ""}`}
												data-seq={post.seq}
												data-swarm-message=""
												key={post.messageId}
											>
												{renderPostText(shown, memberNames, jumpToSeq)}
												{isLong ? (
													<>
														{" "}
														<button
															className={styles["seqPill"]}
															onClick={() =>
																setExpandedSeqs((prev) => {
																	const next = new Set(prev);
																	if (next.has(post.seq)) next.delete(post.seq);
																	else next.add(post.seq);
																	return next;
																})
															}
															type="button"
														>
															{expanded ? t("showLess") : t("showMore")}
														</button>
													</>
												) : null}
												{submit ? (
													<>
														{" "}
														<button
															className={styles["seqPill"]}
															onClick={() => void quoteToAgent(post)}
															title={t("quoteToAgent")}
															type="button"
														>
															↪
														</button>
													</>
												) : null}
											</div>
										);
									})}
								</div>
							);
						})}
					</div>

					{send ? (
						<div className={styles["composerRow"]}>
							<input
								className={styles["searchInput"]}
								onChange={(e) => setBoardDraft(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter" && !e.shiftKey) void handlePost();
								}}
								placeholder={t("boardPlaceholder")}
								value={boardDraft}
							/>
							<Button
								density="compact"
								disabled={!boardDraft.trim()}
								onClick={() => void handlePost()}
							>
								{t("sendPost")}
							</Button>
						</div>
					) : null}
				</>
			) : null}

			{tab === "members" ? (
				<div className={styles["scrollBody"]} data-swarm-members="">
					{killedMembers.length > 0 ? (
						<label
							style={{
								display: "inline-flex",
								alignItems: "center",
								gap: 6,
								fontSize: 12,
							}}
						>
							<input
								checked={showKilled}
								data-swarm-members-show-killed=""
								onChange={(e) => setShowKilled(e.target.checked)}
								type="checkbox"
							/>
							{t("showKilled", killedMembers.length)}
						</label>
					) : null}
					{visibleMembers.map((member) => (
						<div
							className={styles["memberRow"]}
							data-swarm-member-row=""
							key={member.agentName}
						>
							<span
								className={`${styles["dot"]} ${memberDot(member.status)}`}
							/>
							<div className={styles["memberInfo"]}>
								<div
									className={`${styles["memberNameLine"]} ${member.status === "killed" ? styles["memberKilled"] : ""}`}
								>
									<strong>{member.name}</strong>
									<span className={styles["chip"]}>{member.role}</span>
								</div>
								<span className={styles["headerMeta"]}>
									{member.status} · {t("postsCount", member.postCount)}
								</span>
								{member.activity && member.status === "working" ? (
									<span
										className={styles["memberActivity"]}
										data-swarm-member-activity=""
									>
										{member.activity}
									</span>
								) : null}
							</div>
							{openConversation ? (
								<IconButton
									aria-label={t("openConversation")}
									onClick={() => openConversation(member.conversation)}
									title={t("openConversation")}
								>
									<OpenInNewIcon />
								</IconButton>
							) : null}
						</div>
					))}
				</div>
			) : null}

			{tab === "graph" ? (
				<div className={styles["scrollBody"]}>
					<SwarmGraphView snapshot={snapshot} />
				</div>
			) : null}
		</div>
	);
}

function TabButton({
	active,
	badge,
	badgeAlert,
	label,
	onClick,
	testId,
}: {
	readonly active: boolean;
	readonly badge?: number;
	readonly badgeAlert?: boolean;
	readonly label: string;
	readonly onClick: () => void;
	readonly testId: string;
}) {
	return (
		<button
			aria-selected={active}
			className={`${styles["tab"]} ${active ? styles["tabActive"] : ""}`}
			data-testid={testId}
			onClick={onClick}
			role="tab"
			type="button"
		>
			<span>{label}</span>
			{badge !== undefined ? (
				<span
					className={`${styles["tabBadge"]} ${badgeAlert ? styles["tabBadgeAlert"] : ""}`}
				>
					{badge}
				</span>
			) : null}
		</button>
	);
}

function groupConsecutivePosts(
	posts: readonly SwarmSnapshotPost[],
): SwarmSnapshotPost[][] {
	const groups: SwarmSnapshotPost[][] = [];
	for (const post of posts) {
		const lastGroup = groups.at(-1);
		const prev = lastGroup?.at(-1);
		const closeInTime =
			prev !== undefined &&
			prev.author === post.author &&
			Math.abs(Date.parse(post.createdAt) - Date.parse(prev.createdAt)) <
				10 * 60 * 1000;
		if (lastGroup && closeInTime) lastGroup.push(post);
		else groups.push([post]);
	}
	return groups;
}

function renderPostText(
	text: string,
	memberNames: readonly string[],
	onJumpSeq: (seq: number) => void,
): ReactNode[] {
	const lower = new Set(memberNames.map((n) => n.toLowerCase()));
	const parts = text.split(/(\B@[a-zA-Z0-9_-]+|\B#\d+\b)/g);
	let offset = 0;
	return parts.map((part) => {
		const key = `${offset}:${part.slice(0, 12)}`;
		offset += part.length;
		if (part.startsWith("@")) {
			const name = part.slice(1).toLowerCase();
			if (name === "all" || lower.has(name)) {
				return (
					<span className={styles["mentionPill"]} key={key}>
						{part}
					</span>
				);
			}
		}
		if (part.startsWith("#")) {
			const seq = Number(part.slice(1));
			if (Number.isInteger(seq) && seq > 0) {
				return (
					<button
						className={styles["seqPill"]}
						key={key}
						onClick={() => onJumpSeq(seq)}
						type="button"
					>
						{part}
					</button>
				);
			}
		}
		return <Fragment key={key}>{part}</Fragment>;
	});
}

function memberDot(status: SwarmSnapshotMember["status"]): string | undefined {
	switch (status) {
		case "working":
			return styles["dotWorking"];
		case "blocked":
			return styles["dotBlocked"];
		case "waiting":
		case "idle":
			return styles["dotWaiting"];
		default:
			return styles["dotKilled"];
	}
}

function workstreamDot(
	state: SwarmSnapshot["overview"]["workstreams"][number]["state"],
): string | undefined {
	switch (state) {
		case "active":
		case "done":
			return styles["dotWorking"];
		case "blocked":
		case "review":
			return styles["dotBlocked"];
		case "failed":
			return styles["dotFailed"];
		default:
			return styles["dotWaiting"];
	}
}

function formatTime(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
