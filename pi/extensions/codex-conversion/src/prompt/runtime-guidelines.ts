import type { ExecutionMode } from "../adapter/activation/execution-mode.ts";
import { cellGuidelines } from "../shared/execution-copy.ts";
import type { PiSystemPromptOptions } from "./build-system-prompt.ts";

const PI_DEFAULT_GUIDELINES = new Set([
	"Use bash for file operations like ls, rg, find",
	"Be concise in your responses",
	"Show file paths clearly when working with files",
]);

export function formatRuntimeGuidelines(
	options: PiSystemPromptOptions,
	config: {
		executionMode: ExecutionMode;
		replacePiScaffold: boolean;
		piPackageRoot?: string;
		shell?: string | undefined;
		customization: string;
	},
): string {
	const { executionMode, replacePiScaffold, shell, piPackageRoot } = config;
	const active = new Set(options.selectedTools);
	const rules: string[] = [];
	if (replacePiScaffold)
		rules.push(
			...options.selectedTools
				.filter((name) => !options.hiddenTools.includes(name))
				.flatMap((name) => options.toolGuidelines[name] ?? []),
			...options.promptGuidelines,
		);
	if (active.has("exec") && active.has("wait")) {
		rules.push(
			...cellGuidelines({ typescript: executionMode === "psychoscript" }),
		);
	}
	if (piPackageRoot)
		rules.push(
			`Customizing this setup or its extensions→list ${piPackageRoot} before implementing`,
		);
	if (shell) {
		const name = shell.replace(/\\/g, "/").split("/").pop()?.toLowerCase();
		if (name === "fish" || name === "fish.exe") {
			rules.push(
				`Shell=${shell}; set name val (not name=val); exit status→$status (not $?); no heredocs→single-quoted strings or printf`,
			);
		} else if (
			name === "pwsh" ||
			name === "pwsh.exe" ||
			name === "powershell" ||
			name === "powershell.exe"
		) {
			const winPs = name === "powershell" || name === "powershell.exe";
			rules.push(
				`Shell=${shell}; literal text→single quotes or @'...'@ (not <<'EOF'/JSON.stringify()); native exit code→$LASTEXITCODE (not $?)${winPs ? "; curl.exe not curl" : ""}`,
			);
		} else if (name === "cmd" || name === "cmd.exe") {
			rules.push(
				`Shell=${shell}; no single quotes/heredocs; exit status→%ERRORLEVEL%; complex text→files or stdin`,
			);
		} else {
			const zsh = name === "zsh" || name === "zsh.exe";
			rules.push(
				`Shell=${shell}; literal text with backticks/$/quotes→single quotes or <<'EOF', not JSON.stringify()${zsh ? "; quote globs/URLs (*,?,[...]); exit status→rc=$?" : ""}`,
			);
		}
	}
	if (config.customization) rules.push(config.customization);
	return [
		...new Set(
			rules
				.map((rule) => rule.trim())
				.filter(
					(rule) =>
						rule &&
						(!replacePiScaffold ||
							!PI_DEFAULT_GUIDELINES.has(rule.replace(/\.$/, ""))),
				),
		),
	].join("\n");
}
