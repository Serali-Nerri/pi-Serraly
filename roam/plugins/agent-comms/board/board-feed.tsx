import {
	OpenInNewIcon,
	PersonIcon,
	SmartToyIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useOpenConversation } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState, useRef, useLayoutEffect } from "react";
import type { BoardSnapshot } from "../contract.ts";
import { messages } from "../messages.ts";
import css from "./board.module.css";

export function Timestamp({ at }: { at: string }) {
	const date = new Date(at);
	const [day] = useState(() => new Date().toDateString());
	const today = date.toDateString() === day;
	return (
		<time
			title={date.toLocaleString(undefined, {
				dateStyle: "short",
				timeStyle: "short",
			})}
			dateTime={at}
		>
			{today
				? date.toLocaleTimeString(undefined, {
						hour: "2-digit",
						minute: "2-digit",
					})
				: date.toLocaleDateString(undefined, {
						day: "numeric",
						month: "short",
					})}
		</time>
	);
}

export function BoardFeed({
	board,
	seen,
}: {
	board: BoardSnapshot;
	seen: ((seq: number) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const open = useOpenConversation();
	const latest = board.posts.at(-1);
	const last = latest?.seq;
	const previous = useRef(last);
	const scroll = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const node = scroll.current;
		if (node && latest?.mine && previous.current !== last)
			node.scrollTop = node.scrollHeight;
		previous.current = last;
	}, [last, latest?.mine]);
	return (
		<div className={css["scroll"]} ref={scroll}>
			{board.posts.map((post) => {
				const { author, seq } = post;
				const conversation = author.conversation;
				return (
					<article className={css["post"]} key={seq}>
						<div className={css["byline"]}>
							{author.person ? <PersonIcon /> : <SmartToyIcon />}
							{conversation && open ? (
								<button
									className={css["author"]}
									title={t("openConversation")}
									onClick={() => open(conversation)}
								>
									{author.name}
									<OpenInNewIcon />
								</button>
							) : (
								<strong>{author.name}</strong>
							)}
							<Timestamp at={post.at} />
						</div>
						{post.summary ? <strong>{t("summary")}</strong> : null}
						<div className={css["body"]}>{post.text}</div>
					</article>
				);
			})}
			{last !== undefined && seen ? (
				<div
					key={"seen-" + last}
					className={css["end"]}
					ref={(node) => {
						if (!node) return;
						const observer = new IntersectionObserver(([entry]) => {
							if (
								entry?.isIntersecting &&
								document.visibilityState === "visible"
							)
								seen(last);
						});
						const visible = () => {
							observer.disconnect();
							observer.observe(node);
						};
						visible();
						document.addEventListener("visibilitychange", visible);
						return () => {
							observer.disconnect();
							document.removeEventListener("visibilitychange", visible);
						};
					}}
				/>
			) : null}
		</div>
	);
}
