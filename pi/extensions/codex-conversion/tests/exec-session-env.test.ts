import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { createExecCommandTracker } from "../src/tools/exec/command-state.ts";
import { createExecCommandTool } from "../src/tools/exec/command-tool.ts";
import { createExecSessionManager } from "../src/tools/exec/session-manager.ts";
import { resolveExecution } from "../src/tools/exec/shell.ts";

interface SessionState {
	id: string;
	file?: string | undefined;
	model?: Pick<NonNullable<ExtensionToolContext["model"]>, "provider" | "id">;
	thinkingLevel?: ExtensionToolContext["thinkingLevel"];
}

const parentEnv = {
	PI_SESSION_ID: "parent",
	PI_SESSION_FILE: "/parent/session.jsonl",
	PI_PROVIDER: "parent-provider",
	PI_MODEL: "parent-model",
	PI_REASONING_LEVEL: "parent-level",
};

function observeExecEnv(state: SessionState) {
	const seen: NodeJS.ProcessEnv[] = [];
	const sessions = createExecSessionManager({ env: parentEnv });
	sessions.exec = async (input) => {
		seen.push(
			resolveExecution(
				input.shell ?? input.defaultShell,
				input.cmd,
				input.env,
				parentEnv,
			).env,
		);
		return { chunk_id: "test", wall_time_seconds: 0, output: "", exit_code: 0 };
	};
	const tool = createExecCommandTool(createExecCommandTracker(), sessions);
	const ctx = {
		cwd: process.cwd(),
		sessionManager: {
			getSessionId: () => state.id,
			getSessionFile: () => state.file,
		},
		get model() {
			return state.model;
		},
		get thinkingLevel() {
			return state.thinkingLevel;
		},
	} as ExtensionToolContext;
	return async () => {
		await tool.execute(
			"test",
			{ cmd: ":", shell: "/bin/bash" },
			undefined,
			undefined,
			ctx,
		);
		const env = seen.shift();
		assert.ok(env);
		return env;
	};
}

test("T-1: exec_command exports all five values from the current Pi context", async () => {
	const execute = observeExecEnv({
		id: "inner",
		file: "/inner/session.jsonl",
		model: { provider: "openai-codex", id: "gpt-test" },
		thinkingLevel: "high",
	});

	assert.deepEqual(await execute(), {
		PI_SESSION_ID: "inner",
		PI_SESSION_FILE: "/inner/session.jsonl",
		PI_PROVIDER: "openai-codex",
		PI_MODEL: "gpt-test",
		PI_REASONING_LEVEL: "high",
		GIT_OPTIONAL_LOCKS: "0",
	});
});

test("T-2: missing Pi context values remove inherited keys from executionEnv", async () => {
	const state: SessionState = { id: "inner" };
	const execute = observeExecEnv(state);

	assert.deepEqual(await execute(), {
		PI_SESSION_ID: "inner",
		GIT_OPTIONAL_LOCKS: "0",
	});

	state.id = "";
	state.file = "";
	assert.deepEqual(await execute(), { GIT_OPTIONAL_LOCKS: "0" });
});

test("T-3: consecutive calls read updated session, model, and thinking values", async () => {
	const state: SessionState = {
		id: "first",
		file: "/first.jsonl",
		model: { provider: "openai-codex", id: "first-model" },
		thinkingLevel: "high",
	};
	const execute = observeExecEnv(state);
	assert.deepEqual(await execute(), {
		PI_SESSION_ID: "first",
		PI_SESSION_FILE: "/first.jsonl",
		PI_PROVIDER: "openai-codex",
		PI_MODEL: "first-model",
		PI_REASONING_LEVEL: "high",
		GIT_OPTIONAL_LOCKS: "0",
	});

	state.id = "second";
	state.file = "/second.jsonl";
	state.model = { provider: "openai", id: "second-model" };
	state.thinkingLevel = "off";
	assert.deepEqual(await execute(), {
		PI_SESSION_ID: "second",
		PI_SESSION_FILE: "/second.jsonl",
		PI_PROVIDER: "openai",
		PI_MODEL: "second-model",
		PI_REASONING_LEVEL: "off",
		GIT_OPTIONAL_LOCKS: "0",
	});
});

test(
	"T-4: Fish fallback exports current Pi values and skips absent ones",
	{
		skip: process.platform === "win32",
	},
	() => {
		const fish = "/usr/bin/fish";
		const baseEnv = { SHELL: fish, ...parentEnv };
		const current = resolveExecution(
			fish,
			":",
			{
				PI_SESSION_ID: "inner",
				PI_SESSION_FILE: "/inner/session with spaces.jsonl",
				PI_PROVIDER: "openai-codex",
				PI_MODEL: "gpt-test",
				PI_REASONING_LEVEL: "high",
			},
			baseEnv,
		);
		assert.equal(current.shell, "/bin/bash");
		assert.equal(
			current.command,
			"export SHELL=/bin/bash; export PI_SESSION_ID=inner; " +
				"export PI_SESSION_FILE='/inner/session with spaces.jsonl'; " +
				"export PI_PROVIDER=openai-codex; export PI_MODEL=gpt-test; " +
				"export PI_REASONING_LEVEL=high; :",
		);

		const ephemeral = resolveExecution(
			fish,
			":",
			{
				PI_SESSION_ID: "inner",
				PI_SESSION_FILE: undefined,
				PI_PROVIDER: undefined,
				PI_MODEL: undefined,
				PI_REASONING_LEVEL: undefined,
			},
			baseEnv,
		);
		assert.equal(
			ephemeral.command,
			"export SHELL=/bin/bash; export PI_SESSION_ID=inner; :",
		);
	},
);

test("T-5: ordinary environment overrides and Git's optional lock default are preserved", () => {
	const baseEnv = { OTHER: "keep", OVERRIDE: "base", PI_MODEL: "standalone" };
	assert.deepEqual(resolveExecution("/bin/bash", ":", undefined, baseEnv).env, {
		...baseEnv,
		GIT_OPTIONAL_LOCKS: "0",
	});
	assert.deepEqual(
		resolveExecution(
			"/bin/bash",
			":",
			{
				OVERRIDE: "caller",
				GIT_OPTIONAL_LOCKS: "1",
			},
			baseEnv,
		).env,
		{
			OTHER: "keep",
			OVERRIDE: "caller",
			PI_MODEL: "standalone",
			GIT_OPTIONAL_LOCKS: "1",
		},
	);
});
