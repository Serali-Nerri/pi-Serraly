import type { Schema } from "@earendil-works/pi-schema";

type ShellBuilders = Pick<
	typeof import("@earendil-works/pi-schema"),
	"obj" | "opt"
> & {
	str(): Schema<string>;
	num(): Schema<number>;
	bool(): Schema<boolean>;
};

export function execParameters({ obj, opt, str, num, bool }: ShellBuilders) {
	return obj(
		{
			cmd: { ...str(), description: "Shell source. Do not quote as a whole" },
			workdir: opt({ ...str(), description: "Cwd" }),
			shell: opt(str()),
			tty: opt({
				...bool(),
				description: "Keep stdin open for input or interruption",
			}),
			yield_time_ms: opt({
				...num(),
				description: "Wait before returning, ms",
			}),
			max_output_tokens: opt({
				...num(),
				description: "Truncate longer output",
			}),
			login: opt(bool()),
		},
		{ open: true },
	);
}

export function stdinParameters({ obj, opt, str, num, bool }: ShellBuilders) {
	return obj(
		{
			session_id: num(),
			chars: opt({
				...str(),
				description:
					"Nonempty input requires tty=true on exec_command. Omit to read output",
			}),
			yield_time_ms: opt({
				...num(),
				description: "Wait before returning, ms",
			}),
			max_output_tokens: opt({
				...num(),
				description: "Truncate longer output",
			}),
			terminate: opt({
				...bool(),
				description:
					"Stop your process. Pass only session_id and terminate:true",
			}),
		},
		{ open: true },
	);
}

export function normalizeExecArguments<T>(
	input: Record<string, T>,
): Record<string, T> {
	const params = { ...input };
	if (!("cmd" in params) && "command" in params)
		params["cmd"] = params["command"];
	if (!("workdir" in params)) {
		if ("cwd" in params) params["workdir"] = params["cwd"];
		else if ("working_directory" in params)
			params["workdir"] = params["working_directory"];
	}
	return params;
}

export function checkTermination(params: object) {
	if (
		"terminate" in params &&
		params.terminate === true &&
		Object.keys(params).some(
			(key) => key !== "session_id" && key !== "terminate",
		)
	)
		throw new Error(
			"Pass only session_id and terminate: true to stop a process",
		);
}
