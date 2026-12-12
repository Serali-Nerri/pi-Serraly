import { getCurrentTools } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { EXEC_TOOL_NAMES, NESTED_ADAPTER_TOOL_NAMES } from "./tool-set.ts";

const NATIVE_NESTED_SELECTION_ENTRY =
	"pi-codex-conversion-native-nested-selection";

type Branch = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;

function nativeSelectionFormat(branch: Branch) {
	const marker = branch.findLast(
		(entry) =>
			entry.type === "custom" &&
			entry.customType === NATIVE_NESTED_SELECTION_ENTRY,
	);
	if (marker?.type !== "custom") return undefined;
	const { data } = marker;
	if (data && typeof data === "object" && "readAudioDeferred" in data)
		return data.readAudioDeferred === true ? "audio-deferred" : "current";
	return "pre-audio";
}

/** Only a saved Code loadout can imply missing defaults. Empty native
 * selections are deliberate; before native dispatch Pi saved no nested names. */
export function nestedSelectionMigration(
	ctx: ExtensionContext,
	selected: readonly string[],
): "all" | "audio" | undefined {
	const branch = ctx.sessionManager.getBranch();
	const format = nativeSelectionFormat(branch);
	if (format === "current") return;
	if (format === "audio-deferred") return "audio";
	const hasNested = NESTED_ADAPTER_TOOL_NAMES.some((name) =>
		selected.includes(name),
	);
	if (format === "pre-audio") return hasNested ? "audio" : undefined;
	const recordedNames = getCurrentTools(
		branch.flatMap((entry) =>
			entry.type === "message" ? [entry.message] : [],
		),
	).map(({ name }) => name);
	if (!EXEC_TOOL_NAMES.every((name) => recordedNames.includes(name))) return;
	if (hasNested) return "audio";
	if (!NESTED_ADAPTER_TOOL_NAMES.some((name) => recordedNames.includes(name)))
		return "all";
}

/** Pi owns the selected names. Record only when a missing read_audio means
 * host suppression rather than deselection, including after model changes. */
export function recordNativeNestedSelection(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	readAudioDeferred = false,
): void {
	const format = readAudioDeferred ? "audio-deferred" : "current";
	if (nativeSelectionFormat(ctx.sessionManager.getBranch()) !== format)
		pi.appendEntry(NATIVE_NESTED_SELECTION_ENTRY, { readAudioDeferred });
}
