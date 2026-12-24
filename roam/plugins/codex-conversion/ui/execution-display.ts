import type { JsonObject, JsonValue } from "@earendil-works/pi-roam/v1";
import type {
	CardCall,
	ToolCall,
} from "@earendil-works/pi-roam/v1/web/transcript";

export function object(value: JsonValue | undefined): JsonObject | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? value
		: undefined;
}

export function arg(call: CardCall, key: string) {
	const value = call.args.kind === "object" ? call.args.value[key] : undefined;
	return typeof value === "string" ? value : "";
}

export function patchLine(details: JsonObject | undefined) {
	const files = details?.["files"];
	if (!Array.isArray(files) || !files.length) return;
	const more =
		typeof details?.["count"] === "number"
			? details["count"] - files.length
			: 0;
	return (
		files.filter((file) => typeof file === "string").join(", ") +
		(more > 0 ? " +" + more : "")
	);
}

export function callsOf(call: ToolCall) {
	const calls = object(call.details)?.["calls"];
	return Array.isArray(calls)
		? calls.flatMap((value) => {
				const entry = object(value);
				return entry && typeof entry["name"] === "string" ? [entry] : [];
			})
		: [];
}

// The leading notice belongs to the model. Preserve cell output verbatim.
export function cellOutput(call: ToolCall) {
	const notice = object(call.details)?.["notice"];
	return typeof notice === "string" && call.output.startsWith(notice)
		? call.output.slice(notice.length).replace(/^\n+/, "")
		: call.output;
}

// Steps show images but omit successful calls' text. Keep view_media's still-image
// notes in Steps rather than splitting a run with a metadata-only Output card.
const imageNote =
	/^Image .+ \((?:\d+x\d+ -> \d+x\d+, image\/[\w.+-]+|image\/[\w.+-]+, \d+ KB)\)\.$/;

export function mixedOutput(call: ToolCall) {
	if (call.status !== "done" || !call.images.length) return false;
	const output = cellOutput(call).trim();
	if (!output) return false;
	const lines = output.split(/\n+/);
	return !(
		lines.length === call.images.length &&
		lines.every((line) => imageNote.test(line)) &&
		callsOf(call).some(
			(entry) => entry["name"] === "howaboua__pcc__settings__view_media",
		)
	);
}

// Native tools without a transcript card. Never replace a plugin's own registration.
export const nativeActions = new Map<string, string>([
	["pi__docs__tools__read", "Read documentation"],
	["pi__docs__tools__list", "Listed documentation"],
	["pi__things__workspace__things", "Listed things"],
	["pi__things__workspace__workspaces", "Listed workspaces"],
	["pi__things__workspace__open", "Opened thing"],
	["pi__things__workspace__rename", "Renamed item"],
	["pi__markdown_documents__document__make", "Created document"],
	["pi__html_widgets__widget__make", "Created widget"],
]);
const actions = new Map<string, string>([
	...nativeActions,
	["pi__subagents__tools__spawn", "Started subagent"],
	["pi__subagents__tools__send", "Messaged subagent"],
	["pi__subagents__tools__answer", "Read subagent reply"],
	["pi__subagents__tools__list", "Listed subagents"],
	["pi__subagents__tools__stop", "Stopped subagent"],
	["pi__subagents__tools__update", "Updated subagent"],
	["pi__agent_to_agent__messages__send", "Messaged agent"],
	["pi__canvas__board__make", "Created board"],
	["pi__control__plugins__apply", "Applied plugin changes"],
	["pi__control__plugins__errors", "Checked plugin errors"],
	["pi__control__plugins__list", "Listed plugins"],
	["howaboua__web__settings__run", "Browsed the web"],
	["howaboua__pcc__settings__change_reasoning", "Changed reasoning effort"],
	["howaboua__comms__settings__history", "Checked conversation history"],
	["howaboua__comms__settings__notes", "Used session notes"],
	["new_context", "Started a fresh context"],
	["howaboua__skills__settings__skills", "Consulted skills"],
]);

function action(entry: JsonObject) {
	const subject = object(entry["subject"]);
	switch (entry["name"]) {
		case "exec_command":
			return typeof entry["cmd"] === "string"
				? "Ran " + entry["cmd"]
				: "Ran shell command";
		case "write_stdin":
			return entry["terminate"]
				? "Requested command stop"
				: "Interacted with command";
		case "howaboua__pcc__settings__apply_patch": {
			const patch = object(subject?.["patch"]);
			const files = patchLine(patch);
			return (
				(files ? "Edited " + files : "Applied patch") +
				(patch?.["exact"] === false ? " (partial list)" : "")
			);
		}
		case "howaboua__pcc__settings__view_media": {
			const path = entry["path"] ?? subject?.["path"];
			if (typeof path !== "string") return "Viewed media";
			const verb = /[.](mp4|webm|mov|mkv)$/i.test(path)
				? "Viewed video"
				: /[.](wav|mp3|ogg|flac|m4a)$/i.test(path)
					? "Inspected audio"
					: /[.](png|jpe?g|webp|gif|avif|bmp)$/i.test(path)
						? "Viewed image"
						: "Viewed media";
			return verb + " · " + path;
		}
	}
	const name = String(entry["name"]);
	const known = actions.get(name);
	if (known) return known;
	const [, plugin, , tool] = name.split("__");
	const words =
		plugin && tool
			? plugin === tool
				? plugin
				: plugin + " · " + tool
			: String(entry["cellName"] ?? name);
	return "Used " + words.replaceAll("_", " ");
}

export function subjectLine(entry: JsonObject) {
	const title = action(entry);
	if (entry["failed"]) return title + " (failed)";
	if (typeof entry["exitCode"] === "number" && entry["exitCode"] !== 0)
		return title + " (exit " + entry["exitCode"] + ")";
	if (
		entry["name"] === "exec_command" &&
		typeof entry["sessionId"] === "number"
	)
		return title + " (background)";
	return title;
}
