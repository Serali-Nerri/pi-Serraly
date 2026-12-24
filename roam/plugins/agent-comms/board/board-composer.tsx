import { IconButton } from "@earendil-works/elanor-react";
import {
	ArrowUpwardIcon,
	CloseIcon,
	TaskAltIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { BoardSnapshot } from "../contract.ts";
import { messages } from "../messages.ts";
import css from "./board.module.css";

type Thread = BoardSnapshot["threads"][number];
type Action = "reply" | Thread["status"];

type ComposerProps = {
	board: BoardSnapshot;
	current: string;
	active: Thread | undefined;
	busy: boolean;
	editor: boolean;
	commit: (action: Action, text: string, name: string) => Promise<boolean>;
};
export function Composer({
	board,
	current,
	active,
	busy,
	editor,
	commit,
}: ComposerProps) {
	const { t } = useMessages(messages);
	const [name, setName] = useState(current);
	const [choice, choose] = useState<Action>("reply");
	const allowed: Action[] =
		!editor || !active
			? ["reply"]
			: active.status === "open"
				? ["reply", "completed", "abandoned"]
				: ["open"];
	const action = allowed.includes(choice) ? choice : allowed[0]!;
	const [text, draft] = useState("");
	if (active && active.status !== "open" && !editor) return null;
	if (choice !== action) choose(action);
	const label =
		action === "reply"
			? t(active ? "reply" : "post")
			: t(action === "open" ? "reopen" : action);
	const placeholder = t(
		action === "reply" ? (active ? "reply" : "newThread") : "summary",
	);
	const submit = async () => {
		if (
			await commit(action, action === "open" ? "" : text.trim(), name.trim())
		) {
			if (action !== "open") draft("");
			choose("reply");
		}
	};
	return (
		<form
			className={css["composer"]}
			onSubmit={(e) => {
				e.preventDefault();
				void submit();
			}}
		>
			{!active ? (
				<>
					<input
						list="comms-channels"
						aria-label={t("channel")}
						placeholder={t("channel")}
						maxLength={128}
						value={name}
						disabled={busy}
						onChange={(e) => setName(e.target.value)}
					/>
					<datalist id="comms-channels">
						{board.channels.map((c) => (
							<option key={c.name} value={c.name}>
								{c.name}
							</option>
						))}
					</datalist>
				</>
			) : null}
			{action !== "open" ? (
				<textarea
					aria-label={placeholder}
					placeholder={placeholder}
					rows={active ? 2 : 5}
					maxLength={65536}
					value={text}
					disabled={busy}
					onChange={(e) => draft(e.target.value)}
				/>
			) : null}
			<div className={css["tools"]}>
				{active && editor && allowed.length > 1 ? (
					<select
						aria-label={t("status")}
						disabled={busy}
						value={action}
						onChange={(e) => choose(allowed[e.target.selectedIndex] ?? "reply")}
					>
						{allowed.map((value) => (
							<option key={value} value={value}>
								{t(value === "open" ? "reopen" : value)}
							</option>
						))}
					</select>
				) : null}
				<IconButton
					type="submit"
					title={label}
					aria-label={label}
					disabled={
						busy ||
						(!active && !name.trim()) ||
						(action !== "open" && !text.trim())
					}
				>
					{action === "reply" ? (
						<ArrowUpwardIcon />
					) : action === "abandoned" ? (
						<CloseIcon />
					) : (
						<TaskAltIcon />
					)}
				</IconButton>
			</div>
		</form>
	);
}
