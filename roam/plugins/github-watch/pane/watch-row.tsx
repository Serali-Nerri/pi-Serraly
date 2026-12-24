import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import {
	CheckIcon,
	CloseIcon,
	DeleteIcon,
	ErrorLine,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState, type ReactNode } from "react";
import type { Dashboard } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./watch.module.css";

type Watch = Dashboard["watches"][number];
export type Control = "pause" | "resume" | "cancel";

function stamp(at: number) {
	const date = new Date(at);
	return (
		<time
			dateTime={date.toISOString()}
			title={date.toLocaleString(undefined, {
				dateStyle: "short",
				timeStyle: "short",
			})}
		>
			{date.toLocaleTimeString(undefined, {
				hour: "2-digit",
				minute: "2-digit",
				...(date.toDateString() === new Date().toDateString()
					? {}
					: { month: "short", day: "numeric" }),
			})}
		</time>
	);
}

export function WatchRow({
	watch: w,
	owner,
	control,
	pending,
}: {
	watch: Watch;
	owner: string | undefined;
	control: ((id: string, action: Control) => Promise<void>) | undefined;
	pending: boolean;
}) {
	const { t } = useMessages(messages);
	const [confirming, setConfirming] = useState(false);
	const action = w.paused ? "resume" : "pause";
	return (
		<article className={styles["row"]}>
			<div className={styles["line"]}>
				<div className={styles["target"]}>
					<a href={w.url} target="_blank" rel="noopener noreferrer">
						{t(w.kind)} #{w.number}
					</a>
					{owner && <span>{owner}</span>}
				</div>
				{control &&
					(confirming ? (
						<>
							<span>{t("cancelPrompt")}</span>
							<Action
								label={t("confirm")}
								disabled={pending}
								click={() => {
									setConfirming(false);
									void control(w.id, "cancel");
								}}
							>
								<CheckIcon />
							</Action>
							<Action
								label={t("keep")}
								disabled={pending}
								click={() => setConfirming(false)}
							>
								<CloseIcon />
							</Action>
						</>
					) : (
						<>
							<Action
								label={t(action)}
								disabled={pending}
								click={() => void control(w.id, action)}
							>
								<svg
									aria-hidden="true"
									viewBox="0 0 24 24"
									fill="currentColor"
									width="20"
									height="20"
								>
									<path
										d={
											w.paused ? "M7 4v16l13-8Z" : "M6 4h4v16H6zM14 4h4v16h-4z"
										}
									/>
								</svg>
							</Action>
							<Action
								label={t("cancel")}
								disabled={pending}
								click={() => setConfirming(true)}
							>
								<DeleteIcon />
							</Action>
						</>
					))}
			</div>
			<div className={styles["facts"]}>
				{w.paused && <strong>{t("paused")}</strong>}
				{w.pending && <strong>{t("pending")}</strong>}
				{w.kind === "pr" && w.unresolved > 0 && (
					<span>
						{t("unresolved")}: {w.unresolved}
					</span>
				)}
				{w.ci && <span>CI: {w.ci.replaceAll("_", " ")}</span>}
				{w.headSha && <code>{w.headSha.slice(0, 7)}</code>}
			</div>
			<div className={styles["facts"]}>
				<span>
					{t("last")} {w.lastCheckAt ? stamp(w.lastCheckAt) : "—"}
				</span>
				{!w.paused && (
					<span>
						{t(w.retrying ? "retry" : "next")} {stamp(w.nextCheckAt)}
					</span>
				)}
			</div>
			{w.reviewQuota && (
				<span>
					{t("reviewQuota")}
					{w.reviewQuotaCount && w.reviewQuotaCount > 1
						? " · " + w.reviewQuotaCount
						: ""}
				</span>
			)}
			{w.error !== undefined && <ErrorLine text={w.error} />}
		</article>
	);
}

export function Action({
	label,
	disabled,
	click,
	children,
}: {
	label: string;
	disabled: boolean;
	click: () => void;
	children: ReactNode;
}) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger
				render={
					<IconButton
						hierarchy="tertiary"
						aria-label={label}
						disabled={disabled}
						onClick={click}
					/>
				}
			>
				{children}
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup>{label}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
