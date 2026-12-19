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
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";
import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import {
	bool,
	compile,
	obj,
	opt,
	str,
	unknown,
} from "@earendil-works/pi-schema";
import {
	ExecutePatchError,
	type ExecutePatchResult,
} from "../src/patch/types.ts";
import { executePatchWithRust } from "../src/tools/apply-patch/executor.ts";
import { createApplyPatchTool } from "../src/tools/apply-patch/tool.ts";
import { getBundledToolBinaryPath } from "../src/tools/native/binary.ts";
import { parseSingleJsonLine } from "../src/tools/native/runner.ts";

const before = "old-line-marker";
const after = "new-line-marker";
const input = [
	"*** Begin Patch",
	"*** Add File: created.txt",
	"+new-file-marker",
	"*** Update File: note.txt",
	"@@",
	"-" + before,
	"+" + after,
	"*** End Patch",
	"",
].join("\n");
const parityResponse = compile(
	obj(
		{
			status: str(),
			exact: bool(),
			result: unknown(),
			changes: opt(unknown()),
		},
		{ open: true },
	),
);

function temporaryDirectory(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "apply-patch-summary-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

function shippedBinary(): string {
	const binary = getBundledToolBinaryPath("apply_patch");
	assert.ok(
		binary && existsSync(binary),
		"expected shipped apply_patch binary for this platform",
	);
	return binary;
}

function runPatch(binary: string, cwd: string, jsonFlag: string) {
	writeFileSync(join(cwd, "note.txt"), before + "\n");
	const child = spawnSync(binary, [], {
		cwd,
		input,
		env: { ...process.env, PI_APPLY_PATCH_JSON: jsonFlag },
		encoding: "utf8",
		timeout: 10_000,
	});
	assert.ifError(child.error);
	assert.equal(child.status, 0, child.stderr);
	const response = parseSingleJsonLine(child.stdout, "apply_patch");
	assert.ok(
		parityResponse.check(response),
		"native reply should include the summary and exactness",
	);
	return response;
}

test("shipped apply_patch treats 1 and summary as the same JSON flag", (t) => {
	const binary = shippedBinary();
	const withOne = runPatch(binary, temporaryDirectory(t), "1");
	const withSummary = runPatch(binary, temporaryDirectory(t), "summary");
	assert.equal(withOne.status, "success");
	assert.equal(withSummary.status, "success");
	assert.equal(withOne.exact, withSummary.exact);
	assert.deepEqual(withOne.result, withSummary.result);
	assert.equal("changes" in withOne, false);
	assert.equal("changes" in withSummary, false);
});

const wrapperTest = { timeout: 15_000, skip: process.platform === "win32" };

test(
	"createApplyPatchTool sets PI_APPLY_PATCH_JSON=1 and renders the expanded diff",
	wrapperTest,
	async (t) => {
		const binary = shippedBinary();
		const customRustBinariesDir = temporaryDirectory(t);
		const cwd = temporaryDirectory(t);
		const marker = join(cwd, "mode.txt");
		const wrapper = join(customRustBinariesDir, basename(binary));
		writeFileSync(
			wrapper,
			[
				"#!/usr/bin/env node",
				"import { appendFileSync } from 'node:fs';",
				"import { spawnSync } from 'node:child_process';",
				"appendFileSync(" +
					JSON.stringify(marker) +
					", process.env.PI_APPLY_PATCH_JSON + '\\n');",
				"const child = spawnSync(" +
					JSON.stringify(binary) +
					", [], { stdio: 'inherit' });",
				"if (child.error) throw child.error;",
				"process.exitCode = child.status ?? 1;",
				"",
			].join("\n"),
			{ mode: 0o700 },
		);
		writeFileSync(join(cwd, "note.txt"), before + "\n");
		const tool = createApplyPatchTool({ customRustBinariesDir });
		const id = "json-flag-patch";
		const args = { input };
		const ctx = { cwd } as Parameters<typeof tool.execute>[4];
		const previousFlag = process.env["PI_APPLY_PATCH_JSON"];
		process.env["PI_APPLY_PATCH_JSON"] = "summary";
		let result: Awaited<ReturnType<typeof tool.execute>>;
		try {
			result = await tool.execute(id, args, t.signal, undefined, ctx);
		} finally {
			if (previousFlag === undefined) delete process.env["PI_APPLY_PATCH_JSON"];
			else process.env["PI_APPLY_PATCH_JSON"] = previousFlag;
		}

		assert.equal(readFileSync(marker, "utf8"), "1\n");
		assert.equal(readFileSync(join(cwd, "note.txt"), "utf8"), after + "\n");
		assert.equal(result.details.status, "success");
		assert.ok(result.details.result.changedFiles.includes("note.txt"));
		assert.ok(result.details.result.createdFiles.includes("created.txt"));
		assert.equal("changes" in result.details, false);
		assert.equal("changes" in result.details.result, false);

		initTheme("dark", false);
		const theme = {
			fg: (_role, text) => text,
			bold: (text) => text,
		} satisfies Pick<Theme, "fg" | "bold">;
		const renderContext = {
			args,
			cwd,
			toolCallId: id,
			expanded: true,
			executionStarted: true,
			argsComplete: true,
			invalidate() {},
			lastComponent: undefined,
			state: {},
			isPartial: false,
			isError: false,
			showImages: false,
			durationMs: undefined,
			outputPad: 0,
			keyText: () => "",
			keyHint: () => "",
		} satisfies Parameters<NonNullable<typeof tool.renderResult>>[3];
		assert.ok(tool.renderResult && tool.renderCall);
		const renderedResult = tool.renderResult(
			result,
			{ expanded: true, isPartial: false },
			theme as Theme,
			renderContext,
		);
		// The successful stock result slot is empty; its associated call owns the expanded diff.
		assert.deepEqual(renderedResult.render(100), []);
		const display = tool
			.renderCall(args, theme as Theme, renderContext)
			.render(100)
			.map(stripTerminalSequences)
			.join("\n");
		assert.match(display, /note\.txt/);
		assert.match(display, /created\.txt/);
		assert.ok(display.includes(before) && display.includes(after));
		assert.doesNotMatch(display, /\*\*\* (?:Begin|End) Patch/);
	},
);

test(
	"malformed native JSON and valid status failure contracts",
	wrapperTest,
	async (t) => {
		const customRustBinariesDir = temporaryDirectory(t);
		const cwd = temporaryDirectory(t);
		const wrapper = join(customRustBinariesDir, basename(shippedBinary()));
		const execute = (reply: string, status: number) => {
			writeFileSync(
				wrapper,
				[
					"#!/usr/bin/env node",
					"process.stdin.resume();",
					"process.stdin.on('end', () => {",
					"  console.log(" + JSON.stringify(reply) + ");",
					"  process.exitCode = " + status + ";",
					"});",
					"",
				].join("\n"),
				{ mode: 0o700 },
			);
			return executePatchWithRust({
				cwd,
				patchText: input,
				customRustBinariesDir,
				signal: t.signal,
			});
		};
		await assert.rejects(execute("{ malformed", 0), (error: unknown) => {
			assert.ok(error instanceof Error);
			assert.equal(
				error.message,
				"apply_patch failed due to an internal tool error",
			);
			assert.ok(error.cause instanceof SyntaxError);
			return true;
		});
		await assert.rejects(execute('{"status":"success","result":{}}', 0), {
			message: "apply_patch failed due to an internal tool error",
		});
		const partial: ExecutePatchResult = {
			changedFiles: ["created.txt"],
			createdFiles: ["created.txt"],
			deletedFiles: [],
			movedFiles: [],
			fuzz: 0,
		};
		for (const [status, code] of [
			["failure", 0],
			["success", 1],
		] as const) {
			await assert.rejects(
				execute(
					JSON.stringify({
						status,
						error: "fixture error",
						exact: true,
						result: partial,
					}),
					code,
				),
				(error: unknown) => {
					assert.ok(error instanceof ExecutePatchError);
					assert.equal(error.message, "fixture error");
					assert.deepEqual(error.result, partial);
					assert.equal(error.failures.length, 1);
					assert.equal(error.failures[0]?.action.path, "note.txt");
					return true;
				},
			);
		}
	},
);
