import { Button, IconButton, TextArea } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, type FacetSelf } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	ArrowUpwardIcon,
	CodeText,
	ConfirmPopover,
	DeleteIcon,
	EditIcon,
	ErrorLine,
	MenuBookIcon,
	plugin,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
	SessionParts,
	sidePart,
	type SidePartProps,
	WorkingMark,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { messages } from "../messages.ts";
import { NotebookSession, type NotebookViewItem } from "./contract.ts";
import css from "./notebook.module.css";

type Spot = Record<string, never>;
const token = plugin("howaboua.pcc").sidePart<Spot>("notebook");
export function registerNotebook(self: FacetSelf) {
	self.contribute(SessionParts, [
		sidePart({
			token,
			title: messages.message("notebook"),
			icon: MenuBookIcon,
			component: (props: SidePartProps<Spot>) => (
				<NotebookPane
					key={JSON.stringify([props.session, props.conversation])}
					{...props}
				/>
			),
			route: { parse: () => ({ value: {}, inner: [] }), format: () => [] },
			opens: "menu",
			tabs: "one",
			keepMounted: false,
		}),
	]);
}

const viewed = ["view"] as const;
const none = [] as const;
const NEW = Symbol("new");

function NotebookPane({ session, conversation }: SidePartProps<Spot>) {
	const { t } = useMessages(messages);
	const hold = useHeld(NotebookSession, { session, conversation }, viewed);
	const chat = useHeld(AgentConversation, { session, conversation }, none);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const send = held?.can.send;
	const submit = chat.kind === "ready" ? chat.held.can.send?.submit : undefined;
	const action = useAction(held);
	const [editing, setEditing] = useState<string | typeof NEW>();
	const [failure, setFailure] = useState<string>();
	const view = held?.data.view;
	if (!view)
		return (
			<div className={css["empty"]}>
				{hold.kind === "failed" ? (
					t("notebookUnavailable")
				) : (
					<WorkingMark working />
				)}
			</div>
		);

	async function save(item: NotebookViewItem | undefined, source: string) {
		if (!send) return;
		setFailure(undefined);
		const result = await action.run((ctx) =>
			send.save(
				{ name: item?.name ?? null, was: item?.source ?? null, source },
				ctx,
			),
		);
		if (result.kind !== "done") return;
		if (result.value) setEditing(undefined);
		else setFailure(t("itemChanged", item?.name ?? ""));
	}
	const block = (item: NotebookViewItem) =>
		editing === item.name ? (
			<Editor
				key={item.name}
				start={item.source}
				pending={action.pending}
				save={(source) => void save(item, source)}
				cancel={() => setEditing(undefined)}
			/>
		) : (
			<article className={css["item"]} key={item.name}>
				<header className={css["head"]}>
					<div className={css["title"]}>
						<strong>{item.name}</strong>
						{item.description && <span>{item.description}</span>}
					</div>
					{item.kind === "script" && submit && view.shared && (
						<IconButton
							aria-label={t("runScript", item.name)}
							title={t("runScript", item.name)}
							hierarchy="tertiary"
							onClick={() =>
								void submit(
									{
										parts: [t("runRequest", item.name + "()")],
										whenBusy: "followUp",
										requestId: "notebook-run:" + crypto.randomUUID(),
									},
									BACKGROUND_CONTEXT,
								)
							}
						>
							<ArrowUpwardIcon />
						</IconButton>
					)}
					{send && (
						<>
							<IconButton
								aria-label={t("editItem", item.name)}
								title={t("editItem", item.name)}
								hierarchy="tertiary"
								onClick={() => setEditing(item.name)}
							>
								<EditIcon />
							</IconButton>
							<ConfirmPopover
								title={t("removeTitle", item.name)}
								text={t("removeNote")}
								act={t("removeItem", item.name)}
								onConfirm={async (ctx) => {
									if (
										!(await send.remove(
											{ name: item.name, was: item.source },
											ctx,
										))
									)
										setFailure(t("itemChanged", item.name));
								}}
								trigger={
									<IconButton
										aria-label={t("removeItem", item.name)}
										title={t("removeItem", item.name)}
										hierarchy="tertiary"
									>
										<DeleteIcon />
									</IconButton>
								}
							/>
						</>
					)}
				</header>
				<pre className={css["source"]}>
					<CodeText code={item.source} language="typescript" />
				</pre>
			</article>
		);
	const scripts = view.items.filter((item) => item.kind === "script");
	const values = view.items.filter((item) => item.kind === "value");
	return (
		<section className={css["pane"]} data-main-foot="">
			<div className={css["scroll"]}>
				{!view.shared && <p className={css["note"]}>{t("notebookOff")}</p>}
				{view.problem && <ErrorLine text={view.problem} />}
				{(failure ?? action.error) !== undefined && (
					<ErrorLine text={(failure ?? action.error)!} />
				)}
				{!view.items.length && editing !== NEW && (
					<p className={css["note"]}>{t("notebookEmpty")}</p>
				)}
				{scripts.map(block)}
				{values.map(block)}
				{editing === NEW ? (
					<Editor
						start={EXAMPLE}
						pending={action.pending}
						save={(source) => void save(undefined, source)}
						cancel={() => setEditing(undefined)}
					/>
				) : (
					send && (
						<Button
							density="compact"
							hierarchy="tertiary"
							onClick={() => setEditing(NEW)}
						>
							<AddIcon />
							{t("addScript")}
						</Button>
					)
				)}
			</div>
		</section>
	);
}

const EXAMPLE = `// What it does, in one line
async function myScript() {
	const { output } = await tools.exec_command({ cmd: "git status -sb" });
	return output;
}`;

function Editor({
	start,
	pending,
	save,
	cancel,
}: {
	start: string;
	pending: boolean;
	save: (source: string) => void;
	cancel: () => void;
}) {
	const { t } = useMessages(messages);
	const [source, setSource] = useState(start);
	return (
		<div className={css["editor"]}>
			<TextArea
				aria-label={t("sourceLabel")}
				className={css["code"]}
				rows={Math.min(24, Math.max(6, source.split("\n").length + 1))}
				spellCheck={false}
				value={source}
				onValueChange={setSource}
			/>
			<div className={css["actions"]}>
				<Button
					density="compact"
					disabled={pending || !source.trim()}
					onClick={() => save(source)}
				>
					{t("saveItem")}
				</Button>
				<Button density="compact" hierarchy="tertiary" onClick={cancel}>
					{t("cancelItem")}
				</Button>
			</div>
		</div>
	);
}
