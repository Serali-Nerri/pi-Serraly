import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";

const MODE_ENTRY = "codex-persistent";

// A fork copies entries, but the user's choice belongs to the original session.
export function persistentSelected({
	sessionManager,
}: Pick<ExtensionContext, "sessionManager">): boolean {
	const entry = sessionManager
		.getBranch()
		.findLast(
			(item) => item.type === "custom" && item.customType === MODE_ENTRY,
		);
	if (entry?.type !== "custom") return false;
	const data: unknown = entry.data;
	return (
		!!data &&
		typeof data === "object" &&
		"protocol" in data &&
		data.protocol === 1 &&
		"sessionId" in data &&
		data.sessionId === sessionManager.getSessionId() &&
		"enabled" in data &&
		data.enabled === true
	);
}

export function selectPersistent(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	enabled: boolean,
): void {
	pi.appendEntry(MODE_ENTRY, {
		protocol: 1,
		sessionId: ctx.sessionManager.getSessionId(),
		enabled,
	});
}
