import {
	isNotebookExecutionMode,
	type ExecutionMode,
} from "../adapter/activation/execution-mode.ts";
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
		heavySystemPromptOverwrite: boolean;
		replacePiScaffold: boolean;
		piPackageRoot?: string;
		shell?: string | undefined;
		nestedTools: readonly string[];
		customization: string;
	},
): string {
	const {
		executionMode,
		heavySystemPromptOverwrite,
		replacePiScaffold,
		shell,
		piPackageRoot,
	} = config;
	const active = new Set(options.selectedTools);
	const rules: string[] = [];
	const add = (plain: string, compact: string) =>
		rules.push(heavySystemPromptOverwrite ? compact : plain);

	if (replacePiScaffold)
		rules.push(
			...options.selectedTools
				.filter((name) => !options.hiddenTools.includes(name))
				.flatMap((name) => options.toolGuidelines[name] ?? []),
			...options.promptGuidelines,
		);
	if (
		active.has("exec") &&
		active.has("wait") &&
		(!isNotebookExecutionMode(executionMode) || active.has("notebook"))
	) {
		const notebook = isNotebookExecutionMode(executionMode);
		const language = notebook ? "TypeScript" : "JavaScript";
		const shortLanguage = notebook ? "TS" : "JS";
		if (executionMode !== "code")
			add("You may reuse verified bindings.", "Reuse verified bindings only");
		add(
			`Bind complex strings before calling tools from ${language}. Avoid template literals when content has backticks, escapes, or interpolation; use a line array or non-colliding quotes. Check quotes, commas, and closing delimiters before sending.`,
			`${shortLanguage} calls: bind complex strings first; avoid template literals when content has backticks, escapes, or interpolation→line array or non-colliding quotes; check quotes, commas, delimiters`,
		);
		add(
			`Use ${language} for computation, data transformation, and tool orchestration. Combine related calls and branch or loop on their results. Use text() to show the outcome, a blocker, or a decision needed.`,
			`${shortLanguage}→compute, transform, orchestrate tools; batch related calls, branch/loop on results; text()→outcome, blocker or decision`,
		);
		if (notebook) {
			add(
				"Use notebook({}) to manage state. Clean up retained bindings when the task is done.",
				"State→notebook({}); task done→clean up bindings",
			);
			if (config.nestedTools.includes("exec_command"))
				add(
					"Keep canonical artifacts in files. Pass shell state between exec_command calls through files or arguments.",
					"Canonical artifacts→files; shell state across exec_command→files or args",
				);
			add(
				"Run ordinary cells serially. Inspect state after an error before retrying. After a restart, recreate any reported unsaved values.",
				"Ordinary cells→serial; error→inspect state before retry; restart→recreate reported unsaved values",
			);
		}
	}
	if (piPackageRoot)
		rules.push(
			`Pi customization or integration→list ${piPackageRoot} before implementing`,
		);
	if (shell) {
		const name = shell.replace(/\\/g, "/").split("/").pop()?.toLowerCase();
		if (name === "fish" || name === "fish.exe") {
			add(
				`The shell is ${shell}. Follow fish syntax: assign variables with set name val (not name=val), read exit status from $status (not $?), and pass literal multiline text with single-quoted strings or printf instead of heredocs.`,
				`Shell=${shell}; set name val (not name=val); exit status→$status (not $?); no heredocs→single-quoted strings or printf`,
			);
		} else if (
			name === "pwsh" ||
			name === "pwsh.exe" ||
			name === "powershell" ||
			name === "powershell.exe"
		) {
			const winPs = name === "powershell" || name === "powershell.exe";
			add(
				`The shell is ${shell}. Follow PowerShell syntax: pass literal text via single quotes or single-quoted here-strings (@'...'@), not <<'EOF' or JSON.stringify(); check native exit codes with $LASTEXITCODE (not boolean $?)${winPs ? "; use curl.exe instead of the curl alias" : ""}.`,
				`Shell=${shell}; literal text→single quotes or @'...'@ (not <<'EOF'/JSON.stringify()); native exit code→$LASTEXITCODE (not $?)${winPs ? "; curl.exe not curl" : ""}`,
			);
		} else if (name === "cmd" || name === "cmd.exe") {
			add(
				`The shell is ${shell}. Follow cmd syntax: single quotes and heredocs are unsupported, check exit status with %ERRORLEVEL%, and pass complex or multiline text via files or stdin.`,
				`Shell=${shell}; no single quotes/heredocs; exit status→%ERRORLEVEL%; complex text→files or stdin`,
			);
		} else {
			const zsh = name === "zsh" || name === "zsh.exe";
			add(
				`The shell is ${shell}. Follow its syntax and quoting rules. Pass literal text with backticks, $, or quotes via single quotes or a single-quoted heredoc (<<'EOF'), not JSON.stringify() double quotes.${zsh ? " Quote globs and URLs containing *, ?, or [...] so unmatched patterns do not fail. Capture the exit status with rc=$?." : ""}`,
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
