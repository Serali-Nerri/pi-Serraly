import type { JsonObject } from "@earendil-works/pi-roam/v1";
import { formatRunningShellGuidance } from "../shared/execution-copy.ts";
import { parse } from "../shell/command.ts";

// One exec/wait observation. Keep dispatch order even when calls settle in parallel.
// Durable bounds subjects separately; never copy arbitrary arguments or output.
export class ExecutionMetadata {
	#calls: JsonObject[] = [];
	#omitted = 0;
	#failures: string[] = [];
	readonly #shells = new Set<number>();
	readonly #source: string;

	constructor(source: string) {
		this.#source = source;
	}

	// A runtime argument can embed credentials read inside the cell. Never publish
	// its expansion (even a prefix) to transcript readers or discovery hooks.
	#visible(value: string) {
		return ["'", '"', "`"].some((quote) =>
			this.#source.includes(quote + value + quote),
		);
	}

	/** For the agent only: a cell can swallow a rejection it never reports. */
	fail(name: string, message: string) {
		this.#failures.push(
			"- " +
				name +
				": " +
				(message.length > 500 ? message.slice(0, 499) + "…" : message),
		);
	}

	/** Agent-facing lines the transcript card already shows in its own form. */
	guidance(error?: string) {
		const failures = this.#failures.filter(
			(line) => !error?.includes(line.slice(line.indexOf(": ") + 2)),
		);
		const lines: string[] = [];
		if (failures.length)
			lines.push(
				"Nested tool failures (the cell may have handled them):",
				...failures.slice(0, 8),
				...(failures.length > 8
					? ["- " + (failures.length - 8) + " more omitted"]
					: []),
			);
		if (this.#shells.size)
			lines.push(formatRunningShellGuidance([...this.#shells]));
		this.#failures = [];
		return lines;
	}

	start(
		name: string,
		input: JsonObject,
		{
			envId,
			cwd,
			cellName,
		}: {
			envId?: string | undefined;
			cwd?: string | undefined;
			cellName?: string;
		} = {},
	) {
		const track = (result: unknown) => {
			if (name === "write_stdin")
				this.#shells.delete(Number(input["session_id"]));
			if (
				(name === "exec_command" || name === "write_stdin") &&
				result &&
				typeof result === "object" &&
				"session_id" in result &&
				typeof result.session_id === "number"
			)
				this.#shells.add(result.session_id);
		};
		if (this.#calls.length >= 32) {
			this.#omitted++;
			return track;
		}
		const started = performance.now();
		const call: JsonObject = { name };
		if (cellName && cellName !== name) call["cellName"] = cellName;
		if (
			name === "howaboua__pcc__settings__view_media" &&
			typeof input["path"] === "string" &&
			input["path"].length <= 1024 &&
			this.#visible(input["path"])
		)
			call["path"] = input["path"];
		this.#calls.push(call);
		return (result: unknown, failed: boolean, subject?: JsonObject) => {
			track(result);
			call["durationMs"] = Math.round(performance.now() - started);
			call["failed"] = failed;
			if (subject) call["subject"] = subject;
			if (name !== "exec_command" && name !== "write_stdin") return;
			if (name === "write_stdin") {
				if (typeof input["session_id"] === "number")
					call["sessionId"] = input["session_id"];
				if (input["terminate"] === true) call["terminate"] = true;
			}
			if (failed || !result || typeof result !== "object") return;
			if ("exit_code" in result && typeof result.exit_code === "number")
				call["exitCode"] = result.exit_code;
			if ("session_id" in result && typeof result.session_id === "number")
				call["sessionId"] = result.session_id;
			if (name !== "exec_command") return;
			const { cmd, workdir } = parse(name, input);
			if (
				typeof cmd === "string" &&
				cmd.length <= 2048 &&
				this.#visible(cmd) &&
				(!workdir ||
					(typeof workdir === "string" &&
						workdir.length <= 1024 &&
						this.#visible(workdir)))
			) {
				call["cmd"] = cmd;
				if (typeof workdir === "string") call["workdir"] = workdir;
				if (envId) call["envId"] = envId;
				if (cwd) call["cwd"] = cwd;
			}
		};
	}

	take(cellId: string, yielded: boolean, notebook?: string): JsonObject {
		const details: JsonObject = {
			cellId,
			yielded,
			calls: this.#calls,
			omitted: this.#omitted,
		};
		if (notebook) details["notebook"] = notebook;
		this.#calls = [];
		this.#omitted = 0;
		return details;
	}
}
