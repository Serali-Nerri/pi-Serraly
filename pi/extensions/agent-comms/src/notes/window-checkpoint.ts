import {
	buildSessionProjection,
	type CompactionEntryDraft,
	calculateContextTokens,
	type ExtensionContext,
	estimateTokens,
	getLastAssistantUsage,
	type SessionBeforeCompactEvent,
	type SessionBeforeCompactResult,
	type SessionEntry,
} from "@earendil-works/pi-coding-agent";

const MARKER = "pi-notes-compaction/window-checkpoint";

export function isWindowCheckpoint(entry: SessionEntry): boolean {
	return (
		entry.type === "compaction" &&
		entry.details !== null &&
		typeof entry.details === "object" &&
		MARKER in entry.details &&
		entry.details[MARKER] === 1
	);
}

/** Persist one complete native cut, never a partially edited conversation. */
export class WindowCheckpoints {
	private pending: { session: string; firstKeptEntryId: string } | undefined;
	private cachedDraft:
		| { key: string; firstKeptEntryId: string | undefined }
		| undefined;
	private readonly project: (
		entries: readonly SessionEntry[],
	) => SessionEntry[];
	private readonly firstKept:
		| ((entries: readonly SessionEntry[]) => string | undefined)
		| undefined;

	constructor(
		project: (entries: readonly SessionEntry[]) => SessionEntry[],
		firstKept?: (entries: readonly SessionEntry[]) => string | undefined,
	) {
		this.project = project;
		this.firstKept = firstKept;
	}

	draft(entries: readonly SessionEntry[]): CompactionEntryDraft | undefined {
		const key = `${entries.length}:${entries[0]?.id ?? ""}:${entries.at(-1)?.id ?? ""}`;
		if (this.cachedDraft?.key === key) {
			const firstKeptEntryId = this.cachedDraft.firstKeptEntryId;
			return firstKeptEntryId
				? {
						type: "compaction",
						summary: "",
						firstKeptEntryId,
						details: { [MARKER]: 1 },
					}
				: undefined;
		}
		const firstId = this.firstKept
			? this.firstKept(entries)
			: this.project(entries)[0]?.id;
		let firstKeptEntryId: string | undefined;
		if (firstId && firstId !== entries[0]?.id) {
			let previous: Extract<SessionEntry, { type: "compaction" }> | undefined;
			for (let i = entries.length - 1; i >= 0; i--) {
				const entry = entries[i]!;
				if (entry.type === "compaction") {
					previous = entry;
					break;
				}
				if (entry.id === firstId) break;
			}
			if (previous?.firstKeptEntryId !== firstId) {
				firstKeptEntryId = firstId;
			}
		}
		this.cachedDraft = { key, firstKeptEntryId };
		return firstKeptEntryId
			? {
					type: "compaction",
					summary: "",
					firstKeptEntryId,
					details: { [MARKER]: 1 },
				}
			: undefined;
	}

	prepare(
		event: SessionBeforeCompactEvent,
		ctx: ExtensionContext,
	): SessionBeforeCompactResult | undefined {
		if (!this.pending) return;
		const draft = this.draft(event.branchEntries);
		if (
			event.reason !== "manual" ||
			ctx.sessionManager.getSessionId() !== this.pending.session ||
			draft?.firstKeptEntryId !== this.pending.firstKeptEntryId
		)
			return { cancel: true };
		const kept = this.project(event.branchEntries);
		const messages = buildSessionProjection(kept).messages;
		const usage = getLastAssistantUsage(kept);
		return {
			compaction: {
				summary: draft.summary,
				firstKeptEntryId: this.pending.firstKeptEntryId,
				tokensBefore: usage
					? calculateContextTokens(usage)
					: messages.reduce(
							(tokens, message) => tokens + estimateTokens(message),
							0,
						),
				details: draft.details,
			},
		};
	}

	/** Align restored sessions before Pi's first request-time structuredClone. */
	needsRestore(ctx: ExtensionContext): boolean {
		return Boolean(
			this.draft(ctx.sessionManager.getBranch())?.firstKeptEntryId && ctx.model,
		);
	}

	async restore(ctx: ExtensionContext): Promise<void> {
		const draft = this.draft(ctx.sessionManager.getBranch());
		if (!draft?.firstKeptEntryId || !ctx.model) return;
		this.pending = {
			session: ctx.sessionManager.getSessionId(),
			firstKeptEntryId: draft.firstKeptEntryId,
		};
		try {
			await new Promise<void>((resolve, reject) => {
				ctx.compact({
					onComplete: () => resolve(),
					onError: (error) => {
						// Pi cannot cut a small conversation yet. The next completed
						// turn can persist the same complete cut as a boundary draft.
						if (error.message === "Nothing to compact (session too small)")
							resolve();
						else reject(error);
					},
				});
			});
		} finally {
			this.pending = undefined;
		}
	}
}
