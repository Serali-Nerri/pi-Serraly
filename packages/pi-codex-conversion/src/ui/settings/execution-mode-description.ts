import {
	executionModeIssue,
	type ExecutionMode,
} from "../../adapter/activation/execution-mode.ts";

type Rating = 1 | 2 | 3 | 4 | 5;

// Relative ratings across PCC modes. Higher is better, including RAM efficiency.
const modes = {
	vm: {
		description:
			"Fast JavaScript. Reuse variables and functions across calls until a stall or cancellation clears them.",
		toolSpeed: 5,
		compute: 5,
		memoryEfficiency: 5,
		resilience: 2,
	},
	code: {
		description:
			"Fresh JavaScript for each call in the official Codex runtime. Use store and load to carry values between calls.",
		toolSpeed: 3,
		compute: 4,
		memoryEfficiency: 3,
		resilience: 1,
	},
	psychoscript: {
		description:
			"Confined JavaScript without notebook controls. Variables survive stalls. Large idle values move to disk.",
		toolSpeed: 5,
		compute: 2,
		memoryEfficiency: 5,
		resilience: 3,
	},
	"psychoscript-notebook": {
		description:
			"Confined notebook with checkpoints and automatic disk offloading. Accepts TypeScript syntax without type checking.",
		toolSpeed: 5,
		compute: 2,
		memoryEfficiency: 4,
		resilience: 5,
	},
	ts: {
		description:
			"Strict TypeScript checks before execution. Supports Node.js, npm imports and notebook checkpoints.",
		toolSpeed: 3,
		compute: 4,
		memoryEfficiency: 2,
		resilience: 4,
	},
} satisfies Record<
	ExecutionMode,
	{
		description: string;
		toolSpeed: Rating;
		compute: Rating;
		memoryEfficiency: Rating;
		resilience: Rating;
	}
>;

function dots(score: Rating): string {
	return "●".repeat(score) + "○".repeat(5 - score);
}

export function executionModeDescription(
	mode: ExecutionMode,
	width: number,
): string {
	const issue = executionModeIssue(mode);
	if (issue) return issue;
	const ratings = modes[mode];
	const stacked = width < 46;
	const row = (left: string, first: Rating, right: string, second: Rating) =>
		left.padEnd(16) +
		dots(first) +
		(stacked ? "\n" : "    ") +
		right.padEnd(stacked ? 16 : 12) +
		dots(second);
	return [
		ratings.description,
		"",
		row("Tool speed", ratings.toolSpeed, "Compute", ratings.compute),
		row(
			"RAM efficiency",
			ratings.memoryEfficiency,
			"Resilience",
			ratings.resilience,
		),
	].join("\n");
}
