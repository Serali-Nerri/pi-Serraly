import fs from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	bool,
	compile,
	obj,
	oneOf,
	opt,
	str,
	unknown,
	type Static,
} from "@earendil-works/pi-schema";

const CONFIG_FILENAME = "pi-auto-trees.json";
const DEFAULT_SUMMARY_CONFIG = {
	enabled: true,
	model: "openai-codex/gpt-6-luna",
	thinking: "low",
} as const;

const thinkingSchema = oneOf([
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const);

const rootValidator = compile(obj({ summary: opt(unknown()) }, { open: true }));
const summaryValidator = compile(
	obj(
		{
			enabled: opt(unknown()),
			model: opt(unknown()),
			thinking: opt(unknown()),
		},
		{ open: true },
	),
);
const enabledValidator = compile(bool());
const modelValidator = compile(str({ pattern: "\\S" }));
const thinkingValidator = compile(thinkingSchema);

export interface SummaryModelConfig {
	enabled: boolean;
	model: string;
	thinking: Static<typeof thinkingSchema>;
}

function getConfigPath(): string {
	return path.join(getAgentDir(), CONFIG_FILENAME);
}

export function ensureConfigFile(): string {
	const configPath = getConfigPath();
	fs.mkdirSync(path.dirname(configPath), { recursive: true });
	if (!fs.existsSync(configPath)) {
		fs.writeFileSync(
			configPath,
			`${JSON.stringify({ summary: DEFAULT_SUMMARY_CONFIG }, null, 2)}\n`,
			"utf8",
		);
	}
	return configPath;
}

export function readSummaryConfig(): SummaryModelConfig {
	const configPath = ensureConfigFile();
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
	} catch (error) {
		throw new Error(
			`Could not parse ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (!rootValidator.check(parsed)) {
		throw new Error(`Could not parse ${configPath}: expected a JSON object`);
	}
	if (!summaryValidator.check(parsed.summary))
		return { ...DEFAULT_SUMMARY_CONFIG };

	const { enabled, model, thinking } = parsed.summary;

	return {
		enabled: enabledValidator.check(enabled)
			? enabled
			: DEFAULT_SUMMARY_CONFIG.enabled,
		model: modelValidator.check(model)
			? model.trim()
			: DEFAULT_SUMMARY_CONFIG.model,
		thinking: thinkingValidator.check(thinking)
			? thinking
			: DEFAULT_SUMMARY_CONFIG.thinking,
	};
}
