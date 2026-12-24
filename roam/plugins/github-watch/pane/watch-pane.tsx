import { idOf, type SessionId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type Held,
	NotAvailable,
	RefreshIcon,
	useAction,
	useMessages,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { usePaneConversations } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useState } from "react";
import { Action, type Control, WatchRow } from "./watch-row.tsx";
import {
	type Dashboard,
	GitHubWatchSettingsKind as Settings,
} from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./watch.module.css";

const NO_READ = [] as const;
type Manage = NonNullable<Held<typeof Settings.contract>["can"]["manage"]>;

export function WatchPane({ session }: { session: SessionId }) {
	const list = useThings(session, { kind: Settings });
	const row =
		list.kind === "ready"
			? list.rows.findLast((item) => !item.hidden)
			: undefined;
	const id = row && idOf(Settings, row);
	const hold = useThing(Settings, session, id, NO_READ);
	if (list.kind === "failed") return <ErrorLine text={list.error} />;
	if (list.kind === "loading") return null;
	if (!id) return <NotAvailable />;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "loading") return null;
	const manage = hold.kind === "ready" ? hold.held.can.manage : undefined;
	return manage ? (
		<Watches key={session + ":" + id} session={session} manage={manage} />
	) : (
		<NotAvailable />
	);
}

function Watches({ session, manage }: { session: SessionId; manage: Manage }) {
	const { t } = useMessages(messages);
	const conversations = usePaneConversations(session);
	const [data, setData] = useState<Dashboard>();
	const [revision, refresh] = useState(0);
	const { overlap, error, pending } = useAction(manage);
	const write = useAction(manage);
	const [stale, setStale] = useState(false);
	useEffect(() => {
		let disposed = false;
		let timer: ReturnType<typeof setTimeout>;
		async function read() {
			const result = await overlap((ctx) => manage.dashboard({ session }, ctx));
			if (disposed) return;
			setData(result.kind === "done" ? result.value : undefined);
			timer = setTimeout(() => void read(), 15000);
		}
		void read();
		return () => {
			disposed = true;
			clearTimeout(timer);
		};
	}, [session, manage, overlap, revision]);
	async function control(id: string, action: Control) {
		const result = await write.run((ctx) =>
			manage.control({ session, id, action }, ctx),
		);
		setStale(result.kind === "done" && !result.value);
		refresh((n) => n + 1);
	}
	const notice = error ?? write.error ?? (stale ? t("changed") : undefined);
	const groups = Map.groupBy(data?.watches ?? [], (watch) => watch.repo);
	return (
		<div className={styles["pane"]}>
			{groups.size || error ? (
				<div className={styles["toolbar"]}>
					<Action
						label={t("refresh")}
						disabled={pending}
						click={() => {
							setStale(false);
							refresh((n) => n + 1);
						}}
					>
						<RefreshIcon />
					</Action>
				</div>
			) : null}
			{notice !== undefined && <ErrorLine text={notice} />}
			{!data && !error ? t("loading") : null}
			{data && !groups.size ? t("empty") : null}
			{[...groups].map(([repo, watches]) => (
				<section key={repo}>
					<h3 className={styles["repo"]}>{repo}</h3>
					{watches.map((watch) => {
						const owner =
							conversations.kind === "ready"
								? conversations.conversations.find(
										(c) => c.conversation === watch.conversation,
									)
								: undefined;
						return (
							<WatchRow
								key={watch.id}
								watch={watch}
								owner={
									owner?.kind === "main" ? undefined : owner?.name || undefined
								}
								control={data?.canControl ? control : undefined}
								pending={write.pending}
							/>
						);
					})}
				</section>
			))}
		</div>
	);
}
