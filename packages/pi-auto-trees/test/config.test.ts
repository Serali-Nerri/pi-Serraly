import assert from "node:assert/strict";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { readSummaryConfig } from "../src/config.js";

const defaults = {
	enabled: true,
	model: "openai-codex/gpt-6-luna",
	thinking: "low",
};
const configured = { enabled: false, model: "fixture/model", thinking: "max" };
let configPath: string;
let previousAgentDir: string | undefined;

beforeEach(() => {
	const agentDir = mkdtempSync(join(tmpdir(), "auto-trees-config-"));
	configPath = join(agentDir, "pi-auto-trees.json");
	previousAgentDir = process.env["PI_CODING_AGENT_DIR"];
	process.env["PI_CODING_AGENT_DIR"] = agentDir;
});

afterEach(() => {
	if (previousAgentDir === undefined) delete process.env["PI_CODING_AGENT_DIR"];
	else process.env["PI_CODING_AGENT_DIR"] = previousAgentDir;
	rmSync(dirname(configPath), { recursive: true, force: true });
});

test("a missing config file is seeded with the defaults", () => {
	assert.equal(existsSync(configPath), false);
	assert.deepEqual(readSummaryConfig(), defaults);
	const seeded: unknown = JSON.parse(readFileSync(configPath, "utf8"));
	assert.deepEqual(seeded, { summary: defaults });
});

test("accepts extra keys and trims the summary model", () => {
	writeFileSync(
		configPath,
		JSON.stringify({
			future: true,
			summary: { ...configured, model: "  fixture/model \n", future: true },
		}),
	);
	assert.deepEqual(readSummaryConfig(), configured);
});

test("invalid or malformed roots produce a path-bearing parse error", () => {
	for (const value of [null, [], 42, "not an object"]) {
		writeFileSync(configPath, JSON.stringify(value));
		assert.throws(readSummaryConfig, {
			name: "Error",
			message: "Could not parse " + configPath + ": expected a JSON object",
		});
	}
	writeFileSync(configPath, "{");
	assert.throws(
		readSummaryConfig,
		(error: unknown) =>
			error instanceof Error &&
			error.name === "Error" &&
			error.message.startsWith("Could not parse " + configPath + ": "),
	);
});

test("missing or invalid summary objects fall back to defaults", () => {
	for (const summary of [undefined, null, []]) {
		writeFileSync(configPath, JSON.stringify({ summary }));
		assert.deepEqual(readSummaryConfig(), defaults);
	}
});

test("an invalid summary field does not discard valid siblings", () => {
	for (const [key, value] of [
		["enabled", "yes"],
		["model", "   "],
		["thinking", "bogus"],
	] as const) {
		writeFileSync(
			configPath,
			JSON.stringify({ summary: { ...configured, [key]: value } }),
		);
		assert.deepEqual(readSummaryConfig(), {
			...configured,
			[key]: defaults[key],
		});
	}
});
