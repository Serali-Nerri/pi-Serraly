import { Stack } from "@earendil-works/elanor-react";
import { sessionOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Access,
	ActionRow,
	ErrorLine,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SearchField,
	type ThingSettingsProps,
	useAction,
	useHeld,
	useLocate,
	useMessages,
	useRolePlaces,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import {
	type CatalogueRow,
	type PccSettingsKind,
	ToolCatalogue,
	type ToolExposure,
} from "../contract.ts";
import { messages } from "../messages.ts";

type Props = ThingSettingsProps<typeof PccSettingsKind>;
type Mode = ToolExposure[string];
type Member = CatalogueRow["members"][number];
const modes = ["direct", "deferred", "hidden", "disabled"] as const;

export function ToolExposureSettings(props: Props) {
	const { t } = useMessages(messages);
	return (
		<Stack gap="small">
			<RowNote>{t("toolScope")}</RowNote>
			<Preview key={props.workspace} {...props} />
		</Stack>
	);
}

function Preview(props: Props) {
	const { workspace, thing } = props;
	const location = useLocate({ kind: "thing", workspace, thing });
	if (location.kind === "failed") return <ErrorLine text={location.error} />;
	if (location.kind !== "ready") return null;
	return location.path.at(-1)?.kind === SessionWorkspace.name ? (
		<SessionTools {...props} session={sessionOf(workspace)} />
	) : (
		<SessionChoice {...props} />
	);
}

function SessionChoice(props: Props) {
	const { t } = useMessages(messages);
	const places = useRolePlaces(props.workspace, {});
	const [session, setSession] = useState<SessionId>();
	if (places.kind === "failed") return <ErrorLine text={places.error} />;
	if (places.kind !== "ready")
		return (
			<RowNote>
				{places.kind === "loading" ? t("loadingTools") : t("noToolAccess")}
			</RowNote>
		);
	const options = places.rows
		.filter((row) => row.kind === SessionWorkspace.name)
		.map((row) => ({
			value: sessionOf(row.workspace),
			label: [...row.path.slice(1, -1).map((p) => p.name), row.name].join(
				" › ",
			),
		}));
	if (!options.length) return <RowNote>{t("noSessions")}</RowNote>;
	return (
		<>
			<RowList>
				<PickRow
					presentation="dropdown"
					label={t("toolSession")}
					value={session ?? ""}
					options={options}
					placeholder={t("chooseSession")}
					onPick={(value) =>
						setSession(options.find((option) => option.value === value)?.value)
					}
				/>
			</RowList>
			{session && options.some((option) => option.value === session) && (
				<SessionTools key={session} session={session} {...props} />
			)}
		</>
	);
}

function SessionTools({ session, ...props }: Props & { session: SessionId }) {
	const { t } = useMessages(messages);
	const remote = useHeld(ToolCatalogue, { session }, []);
	if (remote.kind === "loading") return <RowNote>{t("loadingTools")}</RowNote>;
	if (remote.kind === "failed") return <ErrorLine text={remote.error} />;
	if (remote.kind !== "ready" || !remote.held.can.configure)
		return <RowNote>{t("noToolAccess")}</RowNote>;
	return <Catalogue {...props} reader={remote.held.can.configure} />;
}

function Catalogue({
	reader,
	held,
	readOnly,
}: Props & { reader: Access<typeof ToolCatalogue, "configure"> }) {
	const { t } = useMessages(messages);
	const [rows, setRows] = useState<readonly CatalogueRow[]>();
	const [query, search] = useState("");
	const load = useAction(reader);
	const write = useAction(held);
	const config = held.can.configure;
	const saved = useWatch(config?.toolExposure);
	const { overlap } = load;
	const [revision, refresh] = useState(0);
	useEffect(() => {
		let current = true;
		void overlap((ctx) => reader.list({}, ctx)).then((result) => {
			if (current && result.kind === "done")
				setRows([...result.value].sort((a, b) => a.name.localeCompare(b.name)));
		});
		return () => {
			current = false;
		};
	}, [overlap, reader, revision]);
	if (!config || !saved) return null;
	const set = (ids: string[], mode: Mode | null) =>
		void write.run((ctx) => config.setToolExposure({ ids, mode }, ctx));
	const effective = (member: Member) =>
		Object.hasOwn(saved, member.id) ? saved[member.id]! : member.initial;
	const filter = query.trim().toLowerCase();
	const matches = (name: string) => name.toLowerCase().includes(filter);
	const visible =
		rows?.filter(
			(row) => matches(row.name) || row.members.some((m) => matches(m.id)),
		) ?? [];
	const ids = visible.flatMap((row) => row.members.map((m) => m.id));
	const registered = new Set(
		rows?.flatMap((row) => row.members.map((m) => m.id)),
	);
	const missing = Object.keys(saved).filter(
		(id) => !registered.has(id) && matches(id),
	);
	const choices = (grouped: boolean) =>
		modes.map((value) => ({
			value,
			label: t(grouped && value === "deferred" ? "grouped" : value),
		}));
	const cost =
		rows?.reduce((sum, row) => {
			const name = row.members.some((m) => effective(m) === "deferred")
				? row.name.length + 2
				: 0;
			return (
				sum +
				name +
				row.members.reduce(
					(n, m) =>
						n + (effective(m) === "direct" ? m.signature.length + 1 : 0),
					0,
				)
			);
		}, 0) ?? 0;
	return (
		<>
			<RowList>
				<ActionRow
					label={load.pending ? t("loadingTools") : t("refreshTools")}
					disabled={load.pending}
					onChoose={() => refresh(revision + 1)}
				/>
			</RowList>
			{load.error !== undefined && <ErrorLine text={load.error} />}
			{rows && (
				<>
					<RowNote>{t("exposureGuide")}</RowNote>
					<SearchField
						value={query}
						onChange={search}
						placeholder={t("toolSearch")}
						clearLabel={t("clearSearch")}
						autoFocus={false}
					/>
					<RowNote>{t("toolCost", rows.length, Math.ceil(cost / 4))}</RowNote>
					{write.error !== undefined && <ErrorLine text={write.error} />}
					{visible.length ? (
						<RowList>
							{!readOnly && (
								<PickRow
									label={t("applyTools", visible.length)}
									presentation="dropdown"
									pending={write.pending}
									value=""
									placeholder={t("chooseMode")}
									options={[
										...choices(false),
										{ value: "reset", label: t("resetTools") },
									]}
									onPick={(value) =>
										set(ids, modes.find((mode) => mode === value) ?? null)
									}
								/>
							)}
							{visible.map((row) => {
								const first = row.members[0]!;
								const value = effective(first);
								const mixed = row.members.some((m) => effective(m) !== value);
								const edited = row.members.some((m) =>
									Object.hasOwn(saved, m.id),
								);
								const initial = row.grouped ? "grouped" : first.initial;
								const description = [
									row.grouped && t("toolActions", row.members.length),
									edited && t("changedTool"),
								]
									.filter(Boolean)
									.join(" · ");
								const options = choices(row.grouped);
								return (
									<PickRow
										key={row.name}
										label={row.name}
										{...(description && { description })}
										presentation="dropdown"
										pending={write.pending}
										value={mixed ? "" : value}
										placeholder={t("mixed")}
										options={
											edited
												? [
														...options,
														{
															value: "reset",
															label: t("resetTool", t(initial)),
														},
													]
												: options
										}
										{...(!readOnly && {
											onPick: (choice) =>
												set(
													row.members.map((m) => m.id),
													modes.find((mode) => mode === choice) ?? null,
												),
										})}
									/>
								);
							})}
						</RowList>
					) : (
						<RowNote>{t("noTools")}</RowNote>
					)}
					{missing.length > 0 && (
						<>
							<RowHeading>{t("unavailableTools")}</RowHeading>
							<RowList>
								{missing.map((id) => (
									<PickRow
										presentation="dropdown"
										key={id}
										label={id}
										value={saved[id]!}
										options={[
											...choices(false),
											{ value: "reset", label: t("resetTools") },
										]}
										{...(!readOnly && {
											onPick: (choice) =>
												set(
													[id],
													modes.find((mode) => mode === choice) ?? null,
												),
										})}
									/>
								))}
							</RowList>
						</>
					)}
				</>
			)}
		</>
	);
}
