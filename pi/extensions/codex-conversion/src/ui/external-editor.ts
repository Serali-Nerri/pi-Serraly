import { spawn } from "node:child_process";
import type { TUI } from "@earendil-works/pi-tui";

export function editorCommand(): string | undefined {
	return (
		process.env["VISUAL"]?.trim() || process.env["EDITOR"]?.trim() || undefined
	);
}

export function splitEditorCommand(
	command: string,
	platform: NodeJS.Platform = process.platform,
): string[] {
	const parts: string[] = [];
	let current = "";
	let quote: '"' | "'" | undefined;
	let escaping = false;
	const useBackslashEscapes = platform !== "win32";
	for (const char of command) {
		if (escaping) {
			current += char;
			escaping = false;
			continue;
		}
		if (useBackslashEscapes && char === "\\") {
			escaping = true;
			continue;
		}
		if (quote) {
			if (char === quote) quote = undefined;
			else current += char;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			continue;
		}
		if (/\s/.test(char)) {
			if (current) {
				parts.push(current);
				current = "";
			}
			continue;
		}
		current += char;
	}
	if (escaping) current += "\\";
	if (current) parts.push(current);
	return parts;
}

/** Hands the terminal to the user's editor until it closes. */
export async function editInTerminal(
	file: string,
	tui: Pick<TUI, "stop" | "start" | "requestRender">,
): Promise<{ ok: true } | { ok: false; error: string }> {
	const [command, ...args] = splitEditorCommand(editorCommand() ?? "");
	if (!command)
		return { ok: false, error: "Set $VISUAL or $EDITOR to edit this file." };
	try {
		tui.stop();
		const status = await new Promise<number | null>((resolve) => {
			const child = spawn(command, [...args, file], {
				stdio: "inherit",
				shell: false,
			});
			child.on("error", () => resolve(null));
			child.on("close", (code) => resolve(code));
		});
		return status === 0
			? { ok: true }
			: { ok: false, error: "Editor exited without saving." };
	} finally {
		tui.start();
		tui.requestRender(true);
	}
}
