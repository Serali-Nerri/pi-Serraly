import { resolve as resolveNativePath } from "node:path";
import { parsePatchActions } from "../../patch/parser.ts";
import {
	arr,
	bool,
	compile,
	int,
	nullable,
	obj,
	oneOf,
	opt,
	str,
} from "@earendil-works/pi-schema";
import {
	ExecutePatchError,
	type ExecutePatchFailure,
	type ExecutePatchResult,
	type ParsedPatchAction,
} from "../../patch/types.ts";
import { getBundledToolBinaryPath } from "../native/binary.ts";
import { parseSingleJsonLine, runBundledTool } from "../native/runner.ts";

const rustApplyPatchValidator = compile(
	obj(
		{
			status: oneOf(["success", "failure"] as const),
			error: opt(nullable(str())),
			exact: opt(bool()),
			result: obj(
				{
					changedFiles: arr(str()),
					createdFiles: arr(str()),
					deletedFiles: arr(str()),
					movedFiles: arr(str()),
					fuzz: int({ minimum: 0 }),
				},
				{ open: true },
			),
		},
		{ open: true },
	),
);

function inferPatchFailures(
	cwd: string,
	patchText: string,
	result: ExecutePatchResult,
	errorMessage: string,
	parsedActions?: readonly ParsedPatchAction[] | undefined,
): ExecutePatchFailure[] {
	let actions: readonly ParsedPatchAction[];
	if (parsedActions) {
		actions = parsedActions;
	} else {
		try {
			actions = parsePatchActions({ text: patchText });
		} catch {
			return [];
		}
	}
	const applied = new Set([
		...result.changedFiles,
		...result.createdFiles,
		...result.deletedFiles,
		...result.movedFiles,
	]);
	const remaining = actions.filter((action) => {
		const resolved = resolveNativePath(cwd, action.path);
		const resolvedMove = action.movePath
			? resolveNativePath(cwd, action.movePath)
			: undefined;
		return (
			!applied.has(action.path) &&
			!applied.has(resolved) &&
			(!action.movePath || !applied.has(action.movePath)) &&
			(!resolvedMove || !applied.has(resolvedMove))
		);
	});
	const mentioned = remaining.find(
		(action) =>
			errorMessage.includes(action.path) ||
			errorMessage.includes(resolveNativePath(cwd, action.path)) ||
			(action.movePath && errorMessage.includes(action.movePath)),
	);
	const target = mentioned ?? remaining[0];
	return target ? [{ action: target, message: errorMessage }] : [];
}

function collapseDuplicatedError(message: string): string {
	const separator = ": ";
	const halfLength = (message.length - separator.length) / 2;
	if (!Number.isInteger(halfLength) || halfLength <= 0) return message;
	const first = message.slice(0, halfLength);
	return message.slice(halfLength, halfLength + separator.length) ===
		separator && message.slice(halfLength + separator.length) === first
		? first
		: message;
}

function windowsAsciiPathIdentity(path: string): string {
	return path.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

function duplicateSourceError(path: string): Error {
	return new Error(
		`apply_patch rejected: multiple file sections resolve to ${path}. Combine changes for each source file into one section; use multiple @@ hunks for one update`,
	);
}

type PatchSection = "started" | "add" | "delete" | "update";

const SOURCE_FILE_HEADERS = [
	["*** Add File: ", "add"],
	["*** Delete File: ", "delete"],
	["*** Update File: ", "update"],
] as const satisfies ReadonlyArray<readonly [string, PatchSection]>;

function hasPatchBoundaries(lines: string[]): boolean {
	return (
		lines[0] !== undefined &&
		trimRustWhitespace(lines[0]) === "*** Begin Patch" &&
		trimRustWhitespace(lines.at(-1)!) === "*** End Patch"
	);
}

function trimRustWhitespace(text: string, endOnly = false): string {
	// Rust str::trim uses Unicode White_Space (not JavaScript's BOM whitespace).
	return text.replace(
		endOnly ? /\p{White_Space}+$/u : /^\p{White_Space}+|\p{White_Space}+$/gu,
		"",
	);
}

function patchLinesForHeaderScan(patchText: string): string[] | undefined {
	const trimmedPatch = trimRustWhitespace(patchText);
	if (!trimmedPatch) return undefined;
	const lines = trimmedPatch
		.split("\n")
		.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
	if (hasPatchBoundaries(lines)) return lines;

	const first = lines[0];
	const last = lines.at(-1);
	if (
		lines.length < 4 ||
		(first !== "<<EOF" && first !== "<<'EOF'" && first !== '<<"EOF"') ||
		!last?.endsWith("EOF")
	) {
		return undefined;
	}
	const innerLines = lines.slice(1, -1);
	return hasPatchBoundaries(innerLines) ? innerLines : undefined;
}

function sourceFileHeader(
	line: string,
): { path: string; section: PatchSection } | undefined {
	for (const [marker, section] of SOURCE_FILE_HEADERS) {
		if (line.startsWith(marker)) {
			return { path: line.slice(marker.length), section };
		}
	}
	return undefined;
}

function sourcePathsFromPatchHeaders(patchText: string): string[] | undefined {
	const lines = patchLinesForHeaderScan(patchText);
	if (!lines) return undefined;

	const paths: string[] = [];
	let section: PatchSection = "started";
	let sawEnvironmentId = false;
	// The final marker was trimmed above, as in StreamingPatchParser::finish.
	for (let index = 1; index < lines.length - 1; index += 1) {
		const originalLine = lines[index]!;
		if (section === "add" && originalLine.startsWith("+")) {
			continue;
		}
		if (
			section === "update" &&
			(originalLine === "" ||
				originalLine.startsWith(" ") ||
				originalLine.startsWith("+") ||
				originalLine.startsWith("-"))
		) {
			continue;
		}
		const line = trimRustWhitespace(originalLine, section === "update");
		if (line === "*** End Patch") return undefined;

		const header = sourceFileHeader(line);
		if (header) {
			if (!header.path) return undefined;
			paths.push(header.path);
			section = header.section;
			continue;
		}

		if (section === "started") {
			if (!line.startsWith("*** Environment ID:")) return undefined;
			const environmentId = trimRustWhitespace(
				line.slice("*** Environment ID:".length),
			);
			if (sawEnvironmentId || !environmentId) return undefined;
			sawEnvironmentId = true;
			continue;
		}
		if (section === "add" || section === "delete") return undefined;

		if (
			line === "@@" ||
			line.startsWith("@@ ") ||
			line === "*** End of File" ||
			line.startsWith("*** Move to: ")
		) {
			continue;
		}
		return undefined;
	}
	return paths;
}

function assertUniqueResolvedSourcePaths(cwd: string, patchText: string): void {
	const sourcePaths = sourcePathsFromPatchHeaders(patchText);
	if (!sourcePaths) return;
	const seen = new Set<string>();
	for (const sourcePath of sourcePaths) {
		const resolvedPath = resolveNativePath(cwd, sourcePath);
		const identity =
			process.platform === "win32"
				? windowsAsciiPathIdentity(resolvedPath)
				: resolvedPath;
		if (seen.has(identity)) throw duplicateSourceError(resolvedPath);
		seen.add(identity);
	}
}

export async function executePatchWithRust({
	cwd,
	patchText,
	signal,
	customRustBinariesDir,
	parsedActions,
}: {
	cwd: string;
	patchText: string;
	signal?: AbortSignal | undefined;
	customRustBinariesDir?: string | undefined;
	parsedActions?: readonly ParsedPatchAction[] | undefined;
}): Promise<ExecutePatchResult> {
	const binary = getBundledToolBinaryPath(
		"apply_patch",
		{},
		customRustBinariesDir,
	);
	if (!binary) {
		throw new Error(
			`apply_patch is unavailable on ${process.platform}-${process.arch}. Ask the user to repair the installation.`,
		);
	}
	assertUniqueResolvedSourcePaths(cwd, patchText);
	const child = await runBundledTool({
		binary,
		args: [],
		stdin: patchText,
		cwd,
		env: { ...process.env, PI_APPLY_PATCH_JSON: "summary" },
		signal,
		label: "apply_patch",
	});
	const parsed = parseSingleJsonLine(child.stdout, "apply_patch", child.stderr);
	if (!rustApplyPatchValidator.check(parsed)) {
		throw new Error("apply_patch failed due to an internal tool error");
	}
	if (parsed.status === "success" && child.status === 0) {
		return parsed.result;
	}

	const errorMessage = collapseDuplicatedError(
		parsed.error ?? child.stderr ?? "apply_patch failed",
	);
	const failures = inferPatchFailures(
		cwd,
		patchText,
		parsed.result,
		errorMessage,
		parsedActions,
	);
	throw new ExecutePatchError(errorMessage, parsed.result, failures);
}
