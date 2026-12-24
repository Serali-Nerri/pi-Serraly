import {
	str,
	bool,
	num,
	opt,
	obj,
	checkValue,
	type JsonObject,
} from "@earendil-works/pi-roam/v1";
import {
	execParameters,
	stdinParameters,
	normalizeExecArguments,
	checkTermination,
} from "../shared/shell-contract.ts";

export const shellContracts = [
	{
		name: "exec_command",
		parameters: execParameters({ str, bool, num, opt, obj }),
	},
	{
		name: "write_stdin",
		parameters: stdinParameters({ str, bool, num, opt, obj }),
	},
];
export function parse(name: string, input: JsonObject) {
	const params =
		name === "exec_command" ? normalizeExecArguments(input) : input;
	const spec = shellContracts.find((tool) => tool.name === name);
	if (!spec) throw new Error("Unknown shell tool");
	const error = checkValue(spec.parameters, params);
	if (error !== undefined) throw new Error(name + ": " + error);
	if (name === "write_stdin") checkTermination(params);
	return params;
}

export function command(input: JsonObject) {
	const shell =
		typeof input["shell"] === "string" &&
		input["shell"] &&
		!/(^|[/\\])fish$/i.test(input["shell"])
			? input["shell"]
			: "/bin/bash";
	const cmd = String(input["cmd"]);
	const name = shell
		.split(/[/\\]/)
		.at(-1)
		?.replace(/\.exe$/i, "")
		.toLowerCase();
	if (name === "cmd") return [shell, "/d", "/s", "/c", cmd];
	if (name === "powershell" || name === "pwsh")
		return [shell, "-NoLogo", "-NoProfile", "-Command", cmd];
	return [shell, input["login"] === false ? "-c" : "-lc", cmd];
}
