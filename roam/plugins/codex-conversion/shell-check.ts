import { plugin } from "@earendil-works/pi-roam/v1";

/**
 * PCC runs its shell inside a cell, where no other plugin's tool hooks see it. A check names a tool PCC calls first:
 * hooks see that call, and an error from it keeps the command from running.
 */
export type ShellCheck = {
	/** Takes `{ name, input }`, the shell call as the agent made it. */
	readonly tool: string;
	readonly applies: (
		name: string,
		input: Readonly<Record<string, unknown>>,
	) => boolean;
};

// Shared token only, as PccToolPresentation.
export const PccShellChecks = plugin("howaboua.pcc").registry<
	ShellCheck | undefined,
	readonly ShellCheck[]
>("shell-checks", { version: 1 });
