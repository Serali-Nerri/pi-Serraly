export const patchHeaders = [
	["*** Add File: ", "add"],
	["*** Delete File: ", "delete"],
	["*** Update File: ", "update"],
] as const;

const WHITE_SPACE = /\p{White_Space}/u;

// Rust str::trim uses Unicode White_Space, which excludes JavaScript's BOM.
// A regex anchored at the end gets very slow on long runs of spaces.
export function trimRustWhitespace(text: string, endOnly = false): string {
	let end = text.length;
	while (end > 0 && WHITE_SPACE.test(text[end - 1]!)) end--;
	let start = 0;
	if (!endOnly) while (start < end && WHITE_SPACE.test(text[start]!)) start++;
	return text.slice(start, end);
}

function boundaryError(lines: string[]): string | undefined {
	if (trimRustWhitespace(lines[0] ?? "") !== "*** Begin Patch") {
		return lines.length === 0
			? "The last line of the patch must be '*** End Patch'"
			: "The first line of the patch must be '*** Begin Patch'";
	}
	if (trimRustWhitespace(lines.at(-1) ?? "") !== "*** End Patch")
		return "The last line of the patch must be '*** End Patch'";
	return undefined;
}

export function patchLines(input: string): string[] | string {
	const text = trimRustWhitespace(input);
	let lines =
		text === ""
			? []
			: text
					.split("\n")
					.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
	let error = boundaryError(lines);
	if (error !== undefined) {
		if (
			lines.length >= 4 &&
			["<<EOF", "<<'EOF'", '<<"EOF"'].includes(lines[0] ?? "") &&
			lines.at(-1)?.endsWith("EOF")
		) {
			lines = lines.slice(1, -1);
			error = boundaryError(lines);
		}
		if (error !== undefined) return error;
	}
	return lines;
}

/** Check headers even for empty update hunks; the executor owns syntax errors. */
export function sourcePathsForDuplicateGuard(
	input: string,
): string[] | undefined {
	const lines = patchLines(input);
	if (typeof lines === "string") return undefined;
	const paths: string[] = [];
	let section: "started" | (typeof patchHeaders)[number][1] = "started";
	let sawEnvironment = false;
	for (let index = 1; index < lines.length - 1; index++) {
		const original = lines[index]!;
		if (section === "add" && original.startsWith("+")) continue;
		if (section === "update" && (original === "" || /^[ +-]/.test(original)))
			continue;
		const line = trimRustWhitespace(original, section === "update");
		if (line === "*** End Patch") return undefined;
		const header = patchHeaders.find(([prefix]) => line.startsWith(prefix));
		if (header !== undefined) {
			const path = line.slice(header[0].length);
			if (!path) return undefined;
			paths.push(path);
			section = header[1];
			continue;
		}
		if (section === "started") {
			if (
				!line.startsWith("*** Environment ID:") ||
				sawEnvironment ||
				!trimRustWhitespace(line.slice("*** Environment ID:".length))
			)
				return undefined;
			sawEnvironment = true;
		} else if (section === "add" || section === "delete") return undefined;
		else if (
			!(
				line === "@@" ||
				line.startsWith("@@ ") ||
				line === "*** End of File" ||
				line.startsWith("*** Move to: ")
			)
		)
			return undefined;
	}
	return paths;
}

export function claimPatchSource(
	seen: Set<string>,
	path: string,
	identity: string,
): void {
	if (seen.has(identity))
		throw new Error(
			`apply_patch rejected: multiple file sections resolve to ${path}. Combine changes for each source file into one section; use multiple @@ hunks for one update`,
		);
	seen.add(identity);
}
