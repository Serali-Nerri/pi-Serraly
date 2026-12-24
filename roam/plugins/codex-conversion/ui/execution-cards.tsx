import {
	agentTool,
	type FacetSelf,
	type JsonObject,
} from "@earendil-works/pi-roam/v1";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	toolCard,
	type ToolCall,
	type ToolCard,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { PccSettingsKind } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./execution.module.css";
import {
	object,
	arg,
	patchLine,
	callsOf,
	cellOutput,
	mixedOutput,
	subjectLine,
	nativeActions,
} from "./execution-display.ts";

type Lookup = (name: string) => ToolCard | undefined;

// Only the tool's published subject survives a cell. Do not reconstruct arguments.
function nestedCall(
	call: ToolCall,
	entry: JsonObject,
	index: number,
): ToolCall {
	return {
		name: String(entry["name"]),
		session: call.session,
		toolCall: call.toolCall + "/c" + index,
		status: entry["failed"] ? "error" : "done",
		args: { kind: "cut", text: "" },
		subject: object(entry["subject"]) ?? null,
		images: [],
		diagnostics: [],
		output: "",
	};
}

function description(call: ToolCall, lookup: Lookup) {
	const details = object(call.details);
	if (call.status === "error") return;
	const calls = callsOf(call);
	const guidance = call.diagnostics
		.filter((note) => note.code === "nested_agents_md")
		.map((note) => note.message.split("\n", 1)[0]);
	const first = calls[0];
	if (!first && !guidance.length)
		return details?.["yielded"] ? messages.message("cellRunning") : undefined;
	if (
		calls.length === 1 &&
		first &&
		!guidance.length &&
		!first["failed"] &&
		!details?.["yielded"] &&
		!first["path"] &&
		!object(first["subject"])?.["patch"]
	) {
		const nested = nestedCall(call, first, 0);
		const label = lookup(nested.name)?.describe?.(nested);
		if (label && !label.object) return label.verb;
	}
	const lines = [...calls.map(subjectLine), ...guidance];
	if (typeof details?.["omitted"] === "number" && details["omitted"] > 0)
		lines.push("+" + details["omitted"] + " more");
	if (details?.["yielded"]) lines.push("Still running");
	return lines.join(" · ");
}

// Ask the registered card before splitting a run. Code, logs and exit status belong in Steps.
function results(call: ToolCall, lookup: Lookup) {
	return callsOf(call).flatMap((entry, index) => {
		if (entry["failed"] || !object(entry["subject"])) return [];
		const nested = nestedCall(call, entry, index);
		const card = lookup(nested.name);
		if (!card || nested.name === "exec" || nested.name === "wait") return [];
		const item =
			card.standalone === true ||
			(typeof card.standalone === "function" && card.standalone(nested.args));
		const Result = item ? card.item : card.result;
		return Result && (item || card.hasResult?.(nested) !== false)
			? [{ nested, Result }]
			: [];
	});
}

export function registerExecutionCards(self: FacetSelf, lookup: Lookup) {
	for (const [name, action] of nativeActions) {
		toolCard(self, name, {
			describe: () => ({
				kind: "tool",
				verb: messages.message("nativeAction", action),
			}),
		});
	}
	const activity: ToolCard = {
		description: (call) => description(call, lookup),
		hasResult: (call) => mixedOutput(call) || results(call, lookup).length > 0,
		result: function Results({ call, inline }) {
			const { t } = useMessages(messages);
			return (
				<div className={styles["activity"]}>
					{results(call, lookup).map(({ nested, Result }) => (
						<Result key={nested.toolCall} call={nested} inline={inline} />
					))}
					{mixedOutput(call) ? (
						<details>
							<summary>{t("output")}</summary>
							<pre>{cellOutput(call)}</pre>
						</details>
					) : null}
				</div>
			);
		},
	};
	toolCard(self, agentTool(PccSettingsKind.name, "view_media"), {
		describe: () => ({ kind: "file", verb: messages.message("viewedMedia") }),
		running: () => ({ kind: "file", verb: messages.message("viewingMedia") }),
		file: (call) => arg(call, "path") || undefined,
		description: (call) => arg(call, "path"),
	});
	toolCard(self, agentTool(PccSettingsKind.name, "change_reasoning"), {
		describe: () => ({
			kind: "tool",
			verb: messages.message("changedReasoning"),
		}),
	});
	toolCard(self, "exec", {
		...activity,
		summary: (count, place) => ({
			message: messages.message("ranCells", count, place),
			count,
		}),
		describe: (call) => ({
			kind: "script",
			verb: messages.message(
				call.status === "interrupted" ? "interruptedCell" : "ranCell",
			),
		}),
		running: (call) => ({
			kind: "script",
			verb: messages.message(
				call.status === "pending" ? "preparingCell" : "runningCell",
			),
		}),
		input: (call) => ({
			code: arg(call, "code"),
			language: "typescript",
		}),
	});
	toolCard(self, "wait", {
		...activity,
		summary: (count, place) => ({
			message: messages.message("waits", count, place),
			count,
		}),
		describe: (call) => ({
			kind: "script",
			verb: messages.message(
				call.args.kind === "object" && call.args.value["terminate"]
					? "stopCell"
					: "waited",
			),
		}),
		running: (call) => ({
			kind: "script",
			verb: messages.message(
				call.args.kind === "object" && call.args.value["terminate"]
					? "stoppingCell"
					: "waiting",
			),
		}),
		input: () => null,
	});
	toolCard(self, agentTool(PccSettingsKind.name, "apply_patch"), {
		describe: () => ({ kind: "edit", verb: messages.message("patch") }),
		running: () => ({ kind: "edit", verb: messages.message("patching") }),
		description: (call) => patchLine(object(call.details)),
		input: (call) => ({ code: arg(call, "input"), language: "diff" }),
	});
}
