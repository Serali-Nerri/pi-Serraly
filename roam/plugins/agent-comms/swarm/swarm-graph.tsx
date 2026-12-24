// SVG Hive + Mentions graph and Timeline Replay bar for the Swarm viewer pane.

import { Button, IconButton } from "@earendil-works/elanor-react";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useState } from "react";
import styles from "../comms.module.css";
import type {
	SwarmSnapshot,
	SwarmSnapshotMember,
	SwarmSnapshotPost,
} from "../contract.ts";
import { messages } from "../messages.ts";

type Props = {
	readonly snapshot: SwarmSnapshot;
};

type Point = { readonly x: number; readonly y: number };

const WIDTH = 640;
const HEIGHT = 300;
const CX = WIDTH / 2;
const CY = HEIGHT / 2;
const SPEEDS = [1, 2, 4] as const;

/** Hive + Mentions SVG graph with Timeline Replay controls. */
export function SwarmGraphView({ snapshot }: Props) {
	const { t } = useMessages(messages);
	const [hideInactive, setHideInactive] = useState(false);
	const [expandAll, setExpandAll] = useState(false);
	const [live, setLive] = useState(true);
	const [replayIdx, setReplayIdx] = useState(snapshot.posts.length);
	const [playing, setPlaying] = useState(false);
	const [speedIdx, setSpeedIdx] = useState(0);

	const totalPosts = snapshot.posts.length;
	const activeCount = live ? totalPosts : Math.min(replayIdx, totalPosts);
	const visiblePosts = useMemo(
		() => snapshot.posts.slice(0, activeCount),
		[snapshot.posts, activeCount],
	);
	const currentPost: SwarmSnapshotPost | undefined =
		!live && activeCount > 0 ? visiblePosts.at(-1) : undefined;

	useEffect(() => {
		if (!playing || totalPosts === 0) return;
		const ms = Math.round(900 / SPEEDS[speedIdx]!);
		const timer = setTimeout(() => {
			setReplayIdx((prev) => {
				if (prev >= totalPosts) {
					setPlaying(false);
					return totalPosts;
				}
				return prev + 1;
			});
		}, ms);
		return () => clearTimeout(timer);
	}, [playing, totalPosts, speedIdx]);

	// Aggregate @all counts and mention edges up to the replay point.
	const { allCounts, edges, activeNames } = useMemo(() => {
		const memberNames = new Set(snapshot.members.map((m) => m.name));
		const counts = new Map<string, number>();
		const edgeMap = new Map<
			string,
			{ from: string; to: string; count: number; viaAll: boolean }
		>();
		const names = new Set<string>();
		for (const post of visiblePosts) {
			names.add(post.author);
			for (const target of post.mentions) {
				names.add(target);
				const key = `d:${post.author}->${target}`;
				const existing = edgeMap.get(key);
				if (existing) existing.count++;
				else
					edgeMap.set(key, {
						from: post.author,
						to: target,
						count: 1,
						viaAll: false,
					});
			}
			if (post.all) {
				counts.set(post.author, (counts.get(post.author) ?? 0) + 1);
				if (expandAll) {
					for (const name of memberNames) {
						if (name === post.author || post.mentions.includes(name)) continue;
						const key = `a:${post.author}->${name}`;
						const existing = edgeMap.get(key);
						if (existing) existing.count++;
						else
							edgeMap.set(key, {
								from: post.author,
								to: name,
								count: 1,
								viaAll: true,
							});
					}
				}
			}
		}
		return {
			allCounts: counts,
			edges: [...edgeMap.values()],
			activeNames: names,
		};
	}, [visiblePosts, snapshot.members, expandAll]);

	const visibleMembers = useMemo(() => {
		const core = snapshot.members.filter(
			(m) => m.role !== "narrator" && m.role !== "monitor",
		);
		if (!hideInactive) return core;
		return core.filter((m) => {
			if (
				currentPost &&
				(m.name === currentPost.author || currentPost.mentions.includes(m.name))
			)
				return true;
			return m.status !== "killed" && activeNames.has(m.name);
		});
	}, [snapshot.members, hideInactive, activeNames, currentPost]);

	const positions = useMemo(() => {
		const map = new Map<string, Point>();
		const coordinator = visibleMembers.find((m) => m.role === "coordinator");
		const others = visibleMembers.filter((m) => m !== coordinator);
		if (coordinator) map.set(coordinator.name, { x: CX, y: CY });
		const radiusX = Math.min(230, Math.max(120, others.length * 36));
		const radiusY = 105;
		others.forEach((member, i) => {
			const angle =
				(i / Math.max(others.length, 1)) * Math.PI * 2 - Math.PI / 2;
			map.set(member.name, {
				x: CX + Math.cos(angle) * radiusX,
				y: CY + Math.sin(angle) * radiusY,
			});
		});
		return map;
	}, [visibleMembers]);

	const togglePlay = () => {
		if (totalPosts === 0) return;
		if (live || replayIdx >= totalPosts) {
			setLive(false);
			setReplayIdx(1);
			setPlaying(true);
			return;
		}
		setPlaying((p) => !p);
	};

	const stepBack = () => {
		setPlaying(false);
		setLive(false);
		setReplayIdx((prev) => Math.max(0, (live ? totalPosts : prev) - 1));
	};

	const stepForward = () => {
		setPlaying(false);
		if (replayIdx + 1 >= totalPosts) {
			setLive(true);
			setReplayIdx(totalPosts);
			return;
		}
		setLive(false);
		setReplayIdx((prev) => Math.min(totalPosts, prev + 1));
	};

	return (
		<div className={styles["graphWrap"]} data-swarm-graph="">
			<div className={styles["graphToolbar"]}>
				<label
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 6,
						fontSize: 12,
					}}
				>
					<input
						checked={hideInactive}
						data-swarm-graph-hide-inactive=""
						onChange={(e) => setHideInactive(e.target.checked)}
						type="checkbox"
					/>
					{t("hideInactive")}
				</label>
				<label
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 6,
						fontSize: 12,
					}}
				>
					<input
						checked={expandAll}
						onChange={(e) => setExpandAll(e.target.checked)}
						type="checkbox"
					/>
					{t("expandAll")}
				</label>
				{currentPost ? (
					<span className={styles["headerMeta"]}>
						#{currentPost.seq} {currentPost.author}
					</span>
				) : null}
			</div>

			<svg
				aria-label="Swarm mention graph"
				className={styles["graphSvg"]}
				role="img"
				viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
			>
				<defs>
					<marker
						id="comms-arrow"
						markerHeight="7"
						markerWidth="7"
						orient="auto-start-reverse"
						refX="9"
						refY="3.5"
					>
						<path
							d="M0,0 L7,3.5 L0,7 z"
							fill="var(--semantic-color-text-secondary)"
						/>
					</marker>
				</defs>
				{edges.map((edge) => {
					const from = positions.get(edge.from);
					const to = positions.get(edge.to);
					if (!from || !to) return null;
					const isCurrent =
						currentPost !== undefined &&
						edge.from === currentPost.author &&
						currentPost.mentions.includes(edge.to);
					const strokeWidth = Math.min(4, 1 + edge.count * 0.6);
					const mx = (from.x + to.x) / 2;
					const my = (from.y + to.y) / 2;
					return (
						<g key={`${edge.viaAll ? "a" : "d"}:${edge.from}->${edge.to}`}>
							<line
								markerEnd="url(#comms-arrow)"
								opacity={isCurrent ? 1 : edge.viaAll ? 0.45 : 0.65}
								stroke={
									isCurrent
										? "var(--semantic-color-text-primary)"
										: "var(--semantic-color-text-secondary)"
								}
								strokeDasharray={edge.viaAll ? "4 4" : undefined}
								strokeWidth={strokeWidth}
								x1={from.x}
								x2={to.x}
								y1={from.y}
								y2={to.y}
							/>
							{edge.count > 1 ? (
								<text
									fill="var(--semantic-color-text-secondary)"
									fontSize="10"
									textAnchor="middle"
									x={mx}
									y={my - 4}
								>
									{edge.count}
								</text>
							) : null}
						</g>
					);
				})}
				{visibleMembers.map((member) => {
					const pt = positions.get(member.name);
					if (!pt) return null;
					const label =
						member.name.length > 14
							? `${member.name.slice(0, 12)}…`
							: member.name;
					const width = Math.max(76, label.length * 7 + 28);
					const allN = allCounts.get(member.name) ?? 0;
					const isActive =
						currentPost !== undefined &&
						(member.name === currentPost.author ||
							currentPost.mentions.includes(member.name));
					return (
						<g key={member.name} transform={`translate(${pt.x}, ${pt.y})`}>
							<rect
								fill="var(--semantic-color-background-canvas)"
								height="26"
								rx="13"
								stroke={
									isActive
										? "var(--semantic-color-text-primary)"
										: "var(--semantic-color-border-secondary)"
								}
								strokeWidth={isActive ? 2 : 1}
								width={width}
								x={-width / 2}
								y="-13"
							/>
							<circle
								cx={-width / 2 + 12}
								cy="0"
								fill={dotColor(member.status)}
								r="3.5"
								stroke={
									member.status === "waiting"
										? "var(--semantic-color-text-secondary)"
										: "none"
								}
								strokeWidth="1.2"
							/>
							<text
								dominantBaseline="central"
								fill="var(--semantic-color-text-primary)"
								fontSize="11"
								fontWeight={member.role === "coordinator" ? 600 : 400}
								textAnchor="middle"
								x="4"
								y="0"
							>
								{label}
							</text>
							{!expandAll && allN > 0 ? (
								<g transform={`translate(${width / 2 - 4}, -16)`}>
									<rect
										fill="var(--semantic-color-background-canvas)"
										height="14"
										rx="7"
										stroke="var(--semantic-color-border-secondary)"
										width="36"
										x="-18"
										y="-7"
									/>
									<text
										dominantBaseline="central"
										fill="var(--semantic-color-text-secondary)"
										fontSize="9"
										textAnchor="middle"
										x="0"
										y="0"
									>
										{t("allBadge", allN)}
									</text>
								</g>
							) : null}
						</g>
					);
				})}
			</svg>

			<div className={styles["replayBar"]}>
				<IconButton
					aria-label={t("replayStepBack")}
					disabled={totalPosts === 0 || (!live && replayIdx <= 0)}
					onClick={stepBack}
					title={t("replayStepBack")}
				>
					<ChevronLeftIcon />
				</IconButton>
				<Button
					data-swarm-replay-play=""
					density="compact"
					disabled={totalPosts === 0}
					hierarchy="secondary"
					onClick={togglePlay}
				>
					{playing ? t("replayPause") : t("replayPlay")}
				</Button>
				<IconButton
					aria-label={t("replayStepForward")}
					disabled={totalPosts === 0 || live}
					onClick={stepForward}
					title={t("replayStepForward")}
				>
					<ChevronRightIcon />
				</IconButton>
				<input
					aria-label="Replay position"
					className={styles["scrubber"]}
					disabled={totalPosts === 0}
					max={totalPosts}
					min={0}
					onChange={(e) => {
						const next = Number(e.target.value);
						setPlaying(false);
						setReplayIdx(next);
						setLive(next >= totalPosts);
					}}
					type="range"
					value={activeCount}
				/>
				<Button
					density="compact"
					hierarchy="tertiary"
					onClick={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
				>
					{SPEEDS[speedIdx]}x
				</Button>
				<Button
					density="compact"
					hierarchy={live ? "primary" : "secondary"}
					onClick={() => {
						setPlaying(false);
						setLive(true);
						setReplayIdx(totalPosts);
					}}
				>
					{t("replayLive")}
				</Button>
			</div>
		</div>
	);
}

function dotColor(status: SwarmSnapshotMember["status"]): string {
	switch (status) {
		case "working":
			return "var(--semantic-color-status-success, #22c55e)";
		case "blocked":
			return "var(--semantic-color-status-warning, #f59e0b)";
		case "waiting":
			return "transparent";
		case "killed":
			return "var(--semantic-color-text-secondary)";
		default:
			return "var(--semantic-color-text-secondary)";
	}
}
