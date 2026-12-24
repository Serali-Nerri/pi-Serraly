import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";

const cli = fileURLToPath(
	new URL("./cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")),
);
const notes = resolve(import.meta.dirname, "../index.ts");
const conversion = fileURLToPath(
	import.meta.resolve("@thelya/pi-codex-conversion"),
);
const observer = join(import.meta.dirname, "observe-context.mjs");

function seed(cwd) {
	const session = SessionManager.create(cwd, join(cwd, "sessions"));
	const message = (role, content) =>
		session.appendMessage({ role, content, timestamp: Date.now() });
	message("system", "base instructions");
	message("user", "retired request");
	message("system", "older instructions");
	session.appendCustomMessageEntry(
		"notes-compaction:window:v1",
		"window cut",
		false,
		{
			protocol: 1,
			kind: "window",
			trim: true,
			identity: {
				firstWindowId: "first",
				currentWindowId: "second",
				windowNumber: 1,
			},
		},
	);
	message("user", "retained request");
	message("system", "later instructions");
	return session.getSessionFile();
}

for (const [first, order] of [
	["Notes", [notes, conversion]],
	["Conversion", [conversion, notes]],
]) {
	test(`Notes preserves system deltas with ${first} first`, (t) => {
		const cwd = mkdtempSync(join(tmpdir(), "pi-window-"));
		t.after(() => rmSync(cwd, { recursive: true, force: true }));
		writeFileSync(
			join(cwd, "pi-agent-comms.json"),
			JSON.stringify({ notes: { active: "all" } }),
		);
		writeFileSync(
			join(cwd, "models.json"),
			JSON.stringify({
				providers: {
					local: {
						api: "openai-responses",
						baseUrl: "http://127.0.0.1:1",
						apiKey: "offline",
						models: [{ id: "gpt-6.2-astra" }],
					},
				},
			}),
		);
		const result = spawnSync(
			process.execPath,
			[
				cli,
				"-ne",
				"-ns",
				"-np",
				"-nt",
				"--no-mcp",
				"--no-themes",
				"--no-approve",
				...order.flatMap((path) => ["-e", path]),
				"-e",
				observer,
				"--offline",
				"--session",
				seed(cwd),
				"--model",
				"local/gpt-6.2-astra",
				"-p",
				"current request",
			],
			{
				cwd,
				env: {
					HOME: cwd,
					USERPROFILE: cwd,
					TMPDIR: cwd,
					TEMP: cwd,
					TMP: cwd,
					PATH: process.env.PATH,
					PI_CODING_AGENT_DIR: cwd,
				},
				encoding: "utf8",
				timeout: 30000,
			},
		);
		if (result.error) throw result.error;
		for (const stage of ["briefing", "context"]) {
			const capture = join(cwd, stage + ".json");
			assert.ok(
				existsSync(capture),
				`Missing ${stage} capture: ${result.stderr}`,
			);
			const messages = JSON.parse(readFileSync(capture, "utf8"));
			assert.deepEqual(
				messages.slice(0, 4).map(({ role, content }) => [role, content]),
				[
					["system", "base instructions\n\nolder instructions"],
					["custom", "window cut"],
					["user", "retained request"],
					["system", "later instructions"],
				],
				stage,
			);
		}
	});
}
