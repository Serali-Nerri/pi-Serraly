// Theme-respecting virtual Notes side pane: folder tree, search, Markdown view, editing, and inline selection comments.

import {
	MarkdownBlock,
	MarkdownRoot,
	useMarkdownBlocks,
} from "@earendil-works/elanor-markdown/react";
import { Button, IconButton, Text } from "@earendil-works/elanor-react";
import {
	BACKGROUND_CONTEXT,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	ChatBubbleIcon,
	DeleteIcon,
	EditIcon,
	ErrorLine,
	RefreshIcon,
	useHeld,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "../comms.module.css";
import {
	CommsSession,
	type NoteDetail,
	type NoteSummary,
} from "../contract.ts";
import type { NotesSpot } from "../contract.web.ts";
import { messages } from "../messages.ts";

const COMMS_READ = ["revision"] as const;
const NO_CONV_READ = [] as const;

/** Notes side pane component. */
export function NotesPaneView(props: SidePartProps<NotesSpot>) {
	return (
		<NotesEditor
			key={JSON.stringify([props.session, props.conversation])}
			{...props}
		/>
	);
}

function NotesEditor({
	session,
	conversation,
	route,
}: SidePartProps<NotesSpot>) {
	const { t } = useMessages(messages);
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

	const [notes, setNotes] = useState<readonly NoteSummary[]>([]);
	const [query, setQuery] = useState("");
	const [selectedPath, setSelectedPath] = useState<string | undefined>(
		route.value.path,
	);
	const [loaded, setDetail] = useState<NoteDetail | null>(null);
	const detail = read && loaded?.path === selectedPath ? loaded : null;
	const [editing, setEditing] = useState(false);
	const [draftText, setDraftText] = useState("");
	const [creating, setCreating] = useState(false);
	const [newPath, setNewPath] = useState("");
	const [error, setError] = useState<string>();
	const [selectedQuote, setSelectedQuote] = useState<string>();
	const [commentText, setCommentText] = useState("");
	const [reloadKey, setReloadKey] = useState(0);
	const viewerRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!read) return;
		if (revision === -1 || reloadKey === -1) return;
		let cancelled = false;
		const controller = new AbortController();
		const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
		void read
			.listNotes({ conversation }, ctx)
			.then((list) => {
				if (cancelled) return;
				setNotes(list);
				setSelectedPath((prev) => {
					if (prev && list.some((n) => n.path === prev)) return prev;
					return route.value.path &&
						list.some((n) => n.path === route.value.path)
						? route.value.path
						: list[0]?.path;
				});
			})
			.catch((err: unknown) => {
				if (!cancelled)
					setError(err instanceof Error ? err.message : String(err));
			});
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [read, conversation, revision, reloadKey, route.value.path]);

	useEffect(() => {
		if (!read || !selectedPath) return;
		if (revision === -1 || reloadKey === -1) return;
		let cancelled = false;
		const controller = new AbortController();
		const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
		void read
			.readNote({ conversation, path: selectedPath }, ctx)
			.then((note) => {
				if (cancelled) return;
				setDetail(note);
				if (!editing) setDraftText(note?.text ?? "");
			})
			.catch((err: unknown) => {
				if (!cancelled)
					setError(err instanceof Error ? err.message : String(err));
			});
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [read, conversation, selectedPath, revision, reloadKey, editing]);

	const filtered = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return notes;
		return notes.filter((n) => n.path.toLowerCase().includes(needle));
	}, [notes, query]);

	const groups = useMemo(() => {
		const map = new Map<string, NoteSummary[]>();
		for (const note of filtered) {
			const rel = note.path.startsWith("/notes/")
				? note.path.slice("/notes/".length)
				: note.path;
			const slash = rel.lastIndexOf("/");
			const folder = slash >= 0 ? rel.slice(0, slash) : "/";
			const list = map.get(folder);
			if (list) list.push(note);
			else map.set(folder, [note]);
		}
		return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
	}, [filtered]);

	const handleSave = useCallback(async () => {
		if (!send || !selectedPath) return;
		setError(undefined);
		try {
			await send.writeNote(
				{ conversation, path: selectedPath, text: draftText },
				BACKGROUND_CONTEXT,
			);
			setEditing(false);
			setReloadKey((k) => k + 1);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [send, conversation, selectedPath, draftText]);

	const handleCreate = useCallback(async () => {
		if (!send || !read || !newPath.trim()) return;
		setError(undefined);
		try {
			const existing = await read.readNote(
				{ conversation, path: newPath.trim() },
				BACKGROUND_CONTEXT,
			);
			const created =
				existing ??
				(await send.writeNote(
					{ conversation, path: newPath.trim(), text: "" },
					BACKGROUND_CONTEXT,
				));
			setCreating(false);
			setNewPath("");
			setSelectedPath(created.path);
			setDraftText(existing?.text ?? "");
			setEditing(true);
			setReloadKey((k) => k + 1);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [send, read, conversation, newPath]);

	const handleDelete = useCallback(async () => {
		if (!send || !selectedPath) return;
		setError(undefined);
		try {
			await send.deleteNote(
				{ conversation, path: selectedPath },
				BACKGROUND_CONTEXT,
			);
			setSelectedPath(undefined);
			setDetail(null);
			setEditing(false);
			setReloadKey((k) => k + 1);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [send, conversation, selectedPath]);

	const captureSelection = useCallback(() => {
		const sel = viewerRef.current?.ownerDocument.getSelection();
		const text = sel?.toString().trim();
		if (text) setSelectedQuote(text.slice(0, 1200));
	}, []);

	const sendComment = useCallback(async () => {
		if (!submit || !selectedPath || !selectedQuote || !commentText.trim())
			return;
		setError(undefined);
		try {
			const message = `Comment on note \`${selectedPath}\`:\n> ${selectedQuote.replaceAll("\n", "\n> ")}\n\n${commentText.trim()}`;
			await submit(
				{
					parts: [message],
					whenBusy: "followUp",
					requestId: `note-comment:${Date.now()}`,
				},
				BACKGROUND_CONTEXT,
			);
			setSelectedQuote(undefined);
			setCommentText("");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [submit, selectedPath, selectedQuote, commentText]);

	return (
		<div className={styles["pane"]} data-comms-notes="">
			<div className={styles["header"]}>
				<span className={styles["headerTitle"]}>{t("notesTitle")}</span>
				<span className={styles["headerMeta"]}>{notes.length}</span>
				<span className={styles["spacer"]} />
				<div className={styles["rowActions"]}>
					{send ? (
						<IconButton
							aria-label={t("newNote")}
							onClick={() => setCreating((v) => !v)}
							title={t("newNote")}
						>
							<AddIcon />
						</IconButton>
					) : null}
					<IconButton
						aria-label={t("refresh")}
						onClick={() => setReloadKey((k) => k + 1)}
						title={t("refresh")}
					>
						<RefreshIcon />
					</IconButton>
					{detail && send && !editing ? (
						<>
							<IconButton
								aria-label={t("edit")}
								onClick={() => {
									setDraftText(detail?.text ?? "");
									setEditing(true);
								}}
								title={t("edit")}
							>
								<EditIcon />
							</IconButton>
							<IconButton
								aria-label={t("delete")}
								onClick={() => void handleDelete()}
								title={t("delete")}
							>
								<DeleteIcon />
							</IconButton>
						</>
					) : null}
					{editing && send ? (
						<Button density="compact" onClick={() => void handleSave()}>
							{t("done")}
						</Button>
					) : null}
					{submit && selectedPath && !editing ? (
						<IconButton
							aria-label={t("comment")}
							onClick={captureSelection}
							onMouseDown={(e) => e.preventDefault()}
							title={t("comment")}
						>
							<ChatBubbleIcon />
						</IconButton>
					) : null}
				</div>
			</div>

			{error ? <ErrorLine text={error} /> : null}

			{creating ? (
				<div className={styles["composerRow"]}>
					<input
						className={styles["searchInput"]}
						onChange={(e) => setNewPath(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") void handleCreate();
							if (e.key === "Escape") setCreating(false);
						}}
						placeholder={t("notePathPlaceholder")}
						value={newPath}
					/>
					<Button
						density="compact"
						disabled={!newPath.trim()}
						onClick={() => void handleCreate()}
					>
						{t("save")}
					</Button>
				</div>
			) : null}

			<div className={styles["notesLayout"]}>
				<div className={styles["notesTree"]}>
					<input
						aria-label={t("searchNotes")}
						className={styles["searchInput"]}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={t("searchNotes")}
						value={query}
					/>
					{groups.length === 0 ? (
						<Text className={styles["headerMeta"]}>{t("noNotes")}</Text>
					) : null}
					{groups.map(([folder, items]) => (
						<div key={folder}>
							{folder !== "/" ? (
								<div className={styles["treeFolder"]}>{folder}</div>
							) : null}
							{items.map((note) => {
								const rel = note.path.startsWith("/notes/")
									? note.path.slice("/notes/".length)
									: note.path;
								const label = rel.includes("/")
									? rel.slice(rel.lastIndexOf("/") + 1)
									: rel;
								return (
									<button
										className={`${styles["treeItem"]} ${note.path === selectedPath ? styles["treeItemActive"] : ""}`}
										key={note.path}
										onClick={() => {
											setSelectedPath(note.path);
											setEditing(false);
											setSelectedQuote(undefined);
										}}
										title={rel}
										type="button"
									>
										<span>{label}</span>
									</button>
								);
							})}
						</div>
					))}
				</div>

				<div className={styles["notesViewer"]} ref={viewerRef}>
					{selectedQuote ? (
						<div className={styles["commentBox"]}>
							<div className={styles["commentQuote"]}>{selectedQuote}</div>
							<input
								className={styles["searchInput"]}
								onChange={(e) => setCommentText(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") void sendComment();
									if (e.key === "Escape") setSelectedQuote(undefined);
								}}
								placeholder={t("commentPlaceholder")}
								value={commentText}
							/>
							<div className={styles["rowActions"]}>
								<Button
									density="compact"
									disabled={!commentText.trim()}
									onClick={() => void sendComment()}
								>
									{t("sendComment")}
								</Button>
								<Button
									density="compact"
									hierarchy="tertiary"
									onClick={() => setSelectedQuote(undefined)}
								>
									{t("cancel")}
								</Button>
							</div>
						</div>
					) : null}

					{!selectedPath ? null : editing ? (
						<textarea
							aria-label={selectedPath}
							className={styles["editorArea"]}
							onChange={(e) => setDraftText(e.target.value)}
							value={draftText}
						/>
					) : detail === null || detail.text === "" ? (
						<Text className={styles["headerMeta"]}>{t("emptyNote")}</Text>
					) : (
						<div className={styles["markdown"]} data-selectable="">
							<RenderedMarkdown markdown={detail.text} />
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

const RenderedMarkdown = memo(function RenderedMarkdown({
	markdown,
}: {
	readonly markdown: string;
}) {
	const { settled, open } = useMarkdownBlocks(markdown);
	return (
		<MarkdownRoot>
			{[...settled, ...open].map((block) => (
				<MarkdownBlock block={block} key={block.start} />
			))}
		</MarkdownRoot>
	);
});
