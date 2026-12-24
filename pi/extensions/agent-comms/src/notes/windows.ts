import { randomUUID } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import {
	sessionEntryToContextMessages,
	type CustomMessageEntryDraft,
	type ExtensionContext,
	type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
	renderPressureReminder,
	renderTaskBoundaryReminder,
	nextReminder,
	reminderProgress,
} from "../shared/reminders.js";
import type { NotesBridge, WindowIdentity } from "./bridge.js";
import { NOTE_RECEIPT, noteReceipt } from "./notes.js";
import {
	branchBackwards,
	completeTailCalls,
	projectTailEntry,
	projectTailMessage,
	tailMessageKey,
} from "./rollover-tail.js";
import { isWindowCheckpoint } from "./window-checkpoint.js";

import {
	messageWindowDetails,
	WINDOW_MESSAGE,
	type WindowDetails,
	windowDetails,
} from "./window-message.js";

export {
	registerWindowRenderer,
	SETTLEMENT_ENTRY,
	WINDOW_MESSAGE,
	windowDetails,
	windowMessage,
} from "./window-message.js";

function hasWindowNote(
	manager: ExtensionContext["sessionManager"],
	windowId: string,
): boolean {
	for (const entry of branchBackwards(manager)) {
		if (entry.type === "custom" && entry.customType === NOTE_RECEIPT) {
			const receipt = noteReceipt(entry.data);
			if (
				receipt &&
				receipt.origin !== "routed" &&
				receipt.revision.mode !== "delete" &&
				receipt.windowId === windowId
			)
				return true;
		}
		if (windowDetails(entry)?.trim) break;
	}
	return false;
}

export class Windows {
	private _current: WindowIdentity | undefined;
	private restoredKey: string | undefined;
	get current(): WindowIdentity | undefined {
		return this._current;
	}
	set current(value: WindowIdentity | undefined) {
		this._current = value;
		this.restoredKey = undefined;
	}
	private identityEntry:
		| Extract<SessionEntry, { type: "custom_message" }>
		| undefined;
	private restoredIdentity:
		| {
				entryId: string;
				timestamp: number;
				prepare: NotesBridge["prepareReminder"];
				message: AgentMessage;
		  }
		| undefined;
	private compactedSinceBoundary = false;
	private nativeKeptEntry: string | undefined;
	private reminders = new Set<string>();
	private taskBoundaryThresholds = new Map<string, number>();
	restore(entries: readonly SessionEntry[]): void {
		const key = `${entries.length}:${entries[0]?.id ?? ""}:${entries.at(-1)?.id ?? ""}`;
		if (this.restoredKey === key) return;
		this._current = undefined;
		this.identityEntry = undefined;
		this.compactedSinceBoundary = false;
		this.nativeKeptEntry = undefined;
		this.reminders.clear();
		this.taskBoundaryThresholds.clear();
		let seenCompaction = false;
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i]!;
			if (entry.type === "compaction") {
				if (isWindowCheckpoint(entry)) {
					if (this.nativeKeptEntry === undefined)
						this.nativeKeptEntry = entry.firstKeptEntryId;
				} else {
					// Compaction frees capacity, but does not create a new window identity.
					this.compactedSinceBoundary = true;
					seenCompaction = true;
				}
				continue;
			}
			if (entry.type !== "custom_message") continue;
			const details = windowDetails(entry);
			if (!details) continue;
			if (
				!this.identityEntry &&
				(details.kind === "window" || details.kind === "identity")
			)
				this.identityEntry = entry;
			if (details.kind === "window") {
				if (!this._current) this._current = details.identity;
				if (details.trim) break;
			} else if (details.kind === "task-boundary") {
				const winId = details.identity.currentWindowId;
				const mark = details.threshold ?? 1;
				const previous = this.taskBoundaryThresholds.get(winId) ?? 0;
				if (mark > previous) this.taskBoundaryThresholds.set(winId, mark);
			} else if (
				!seenCompaction &&
				(details.kind === "reminder" || details.kind === "urgent")
			) {
				this.reminders.add(
					`${details.identity.currentWindowId}:${details.kind}`,
				);
			}
		}
		this.restoredKey = key;
	}
	next(): WindowIdentity {
		const id = randomUUID();
		return this.current
			? {
					firstWindowId: this.current.firstWindowId,
					currentWindowId: id,
					previousWindowId: this.current.currentWindowId,
					windowNumber: this.current.windowNumber + 1,
				}
			: { firstWindowId: id, currentWindowId: id, windowNumber: 0 };
	}
	remaining(ctx: ExtensionContext) {
		const usage = ctx.getContextUsage();
		const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
		const tokens = usage?.tokens;
		const remainingTokens =
			tokens === undefined ||
			tokens === null ||
			!Number.isFinite(tokens) ||
			!Number.isFinite(contextWindow) ||
			contextWindow <= 0
				? undefined
				: Math.max(0, contextWindow - Math.max(0, tokens));
		return {
			contextWindow,
			windowId: this.current?.currentWindowId,
			remainingTokens,
			remainingPercent:
				remainingTokens === undefined
					? undefined
					: Math.round((remainingTokens / contextWindow) * 1000) / 10,
		};
	}
	reminder(
		ctx: ExtensionContext,
		taskBoundaryReminder = 0,
		checkpointReminder = true,
		taskCompletionRollover = false,
	): CustomMessageEntryDraft | undefined {
		const { remainingTokens, contextWindow, remainingPercent } =
			this.remaining(ctx);
		if (
			!this.current ||
			remainingTokens === undefined ||
			remainingPercent === undefined
		)
			return;
		const usedTokens = contextWindow - remainingTokens;
		const windowId = this.current.currentWindowId;
		const progress = reminderProgress(
			usedTokens,
			contextWindow,
			taskBoundaryReminder,
		);
		const level =
			!checkpointReminder || this.reminders.has(windowId + ":urgent")
				? 90
				: this.reminders.has(windowId + ":reminder")
					? 85
					: 0;
		const lastMark = this.taskBoundaryThresholds.get(windowId) ?? 0;
		// A legacy threshold-less receipt represented the first interval.
		const next = nextReminder(
			progress,
			level,
			lastMark === 1 ? taskBoundaryReminder : lastMark,
		);
		if (!next) return;
		const { kind } = next;
		const taskBoundaryThreshold =
			next.kind === "task-boundary" ? next.milestone : undefined;
		if (taskBoundaryThreshold !== undefined)
			this.taskBoundaryThresholds.set(windowId, taskBoundaryThreshold);
		else this.reminders.add(windowId + ":" + kind);
		this.restoredKey = undefined;
		return {
			type: "custom_message",
			customType: WINDOW_MESSAGE,
			content:
				kind === "task-boundary"
					? renderTaskBoundaryReminder(
							usedTokens,
							contextWindow,
							hasWindowNote(ctx.sessionManager, this.current.currentWindowId),
							taskCompletionRollover,
						)
					: renderPressureReminder(remainingPercent, kind === "urgent"),
			display: true,
			details: {
				protocol: 1,
				kind,
				identity: this.current,
				trim: false,
				...(taskBoundaryThreshold !== undefined
					? { threshold: taskBoundaryThreshold }
					: {}),
			} satisfies WindowDetails,
		};
	}
	projectMessages(
		messages: readonly AgentMessage[],
		prepareIdentity?: NotesBridge["prepareReminder"],
	): AgentMessage[] {
		if (this.compactedSinceBoundary) {
			// A later Pi/PCC summary keeps its own suffix, not the original tail.
			// If that suffix still crosses a Notes boundary, keep the tail's
			// content policy on the surviving pre-boundary messages.
			const boundary = messages.findLastIndex(
				(message) =>
					message.role === "custom" &&
					messageWindowDetails(message.customType, message.details)?.trim ===
						true,
			);
			const marker = messages[boundary];
			const tail =
				marker?.role === "custom" &&
				messageWindowDetails(marker.customType, marker.details)?.tail;
			if (tail)
				messages = [
					...this.projectTailMessages(messages.slice(0, boundary), tail, true),
					...messages.slice(boundary),
				];
			const summary = messages.findIndex(
				(message) => message.role === "compactionSummary",
			);
			const entry = this.identityEntry;
			const details = entry && windowDetails(entry);
			const hasIdentity = messages.some((message) => {
				const current =
					message.role === "custom" &&
					messageWindowDetails(message.customType, message.details);
				return (
					current &&
					(current.kind === "window" || current.kind === "identity") &&
					current.identity.currentWindowId === this.current?.currentWindowId
				);
			});
			if (
				summary < 0 ||
				messages[0]?.role !== "system" ||
				!entry ||
				!details ||
				typeof entry.content !== "string" ||
				hasIdentity
			)
				return [...messages];
			const timestamp = messages[summary]!.timestamp;
			if (
				this.restoredIdentity?.entryId !== entry.id ||
				this.restoredIdentity.timestamp !== timestamp ||
				this.restoredIdentity.prepare !== prepareIdentity
			) {
				const draft: CustomMessageEntryDraft = {
					type: "custom_message",
					customType: WINDOW_MESSAGE,
					content: `${entry.content}\n\nIf no checkpoint is available, use history to recover missing context.`,
					display: false,
					details: {
						...details,
						kind: "identity",
						trim: false,
					} satisfies WindowDetails,
				};
				const prepared = prepareIdentity?.(draft) ?? draft;
				this.restoredIdentity = {
					entryId: entry.id,
					timestamp,
					prepare: prepareIdentity,
					message: {
						role: "custom",
						customType: prepared.customType,
						content: prepared.content,
						display: prepared.display,
						details: prepared.details,
						timestamp,
					},
				};
			}
			// Carry the older identity ahead of its summary, outside opaque native replay.
			return [
				...messages.slice(0, summary),
				this.restoredIdentity.message,
				...messages.slice(summary),
			];
		}
		let boundary = -1;
		let tail: WindowDetails["tail"];
		for (let i = 0; i < messages.length; i++) {
			const message = messages[i]!;
			if (message.role !== "custom") continue;
			const details = messageWindowDetails(message.customType, message.details);
			if (!details && message.customType === WINDOW_MESSAGE)
				throw new Error(
					"Invalid saved context window. Open an intact session branch to continue.",
				);
			if (details?.kind === "window" && details.trim) {
				boundary = i;
				tail = details.tail;
			}
		}
		if (boundary < 0) return [...messages];
		const system = getCurrentSystemMessage(messages.slice(0, boundary));
		let kept = boundary - 1;
		while (
			tail &&
			kept >= 0 &&
			tailMessageKey(messages[kept]!) !== tail.firstMessage
		)
			kept--;
		const start =
			kept >= 0
				? kept
				: tail && this.nativeKeptEntry === tail.firstKeptEntryId
					? 0
					: boundary;
		const carried = tail
			? this.projectTailMessages(messages.slice(start, boundary), tail, false)
			: [];
		return [
			...(system ? [system] : []),
			...carried,
			...messages.slice(boundary),
		];
	}
	private projectTailMessages(
		messages: readonly AgentMessage[],
		tail: NonNullable<WindowDetails["tail"]>,
		preserveSummary: boolean,
	): AgentMessage[] {
		const complete =
			tail.mode === "full" ? completeTailCalls(messages) : undefined;
		return messages.flatMap((message) => {
			if (message.role === "system" || message.role === "compactionSummary")
				return preserveSummary ? [message] : [];
			const projected = projectTailMessage(message, tail.mode, complete);
			return projected ? [projected] : [];
		});
	}
	private branchCut(entries: readonly SessionEntry[]): {
		boundary: number;
		tail: WindowDetails["tail"];
		first: number;
		start: number;
	} {
		let boundary = -1;
		let summarized = false;
		let tail: WindowDetails["tail"];
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i]!;
			// Normal Pi/PCC compaction has already chosen its own checkpoint.
			if (entry.type === "compaction" && !isWindowCheckpoint(entry)) {
				summarized = true;
				continue;
			}
			const details = windowDetails(entry);
			if (details?.kind === "window" && details.trim) {
				boundary = i;
				tail = details.tail;
				break;
			}
		}
		let first = -1;
		if (tail)
			for (let i = boundary - 1; i >= 0; i--) {
				if (entries[i]!.id === tail.firstKeptEntryId) {
					first = i;
					break;
				}
				if (windowDetails(entries[i]!)?.trim) break;
			}
		const start = summarized ? 0 : first >= 0 ? first : Math.max(0, boundary);
		return { boundary, tail, first, start };
	}
	firstKeptEntryId(entries: readonly SessionEntry[]): string | undefined {
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i]!;
			if (entry.type === "compaction" && !isWindowCheckpoint(entry)) {
				return entries[0]?.id;
			}
			const details = windowDetails(entry);
			if (details?.kind === "window" && details.trim) {
				const tail = details.tail;
				if (tail) {
					for (let j = i - 1; j >= 0; j--) {
						if (entries[j]!.id === tail.firstKeptEntryId) return entries[j]!.id;
						if (windowDetails(entries[j]!)?.trim) break;
					}
				}
				return entry.id;
			}
		}
		return entries[0]?.id;
	}
	projectBranch(entries: readonly SessionEntry[]): SessionEntry[] {
		const { boundary, tail, first, start } = this.branchCut(entries);
		const complete =
			tail?.mode === "full" && first >= 0
				? completeTailCalls(
						entries
							.slice(first, boundary)
							.flatMap(sessionEntryToContextMessages),
					)
				: undefined;
		return entries.slice(start).map((entry, index): SessionEntry =>
			isWindowCheckpoint(entry)
				? {
						type: "custom",
						id: entry.id,
						parentId: entry.parentId,
						timestamp: entry.timestamp,
						customType: "notes-compaction:window-checkpoint",
					}
				: tail &&
					  first >= 0 &&
					  start + index >= first &&
					  start + index < boundary
					? projectTailEntry(entry, tail.mode, complete)
					: entry,
		);
	}
}
