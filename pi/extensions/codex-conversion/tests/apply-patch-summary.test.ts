import assert from "node:assert/strict";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { createApplyPatchTool } from "../src/tools/apply-patch/tool.ts";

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

function temporaryDirectory(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "apply-patch-summary-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

test(
	"createApplyPatchTool reports changed paths and renders the expanded diff",
	{ timeout: 15_000 },
	async (t) => {
		const cwd = temporaryDirectory(t);
		writeFileSync(join(cwd, "note.txt"), before + "\n");
		const tool = createApplyPatchTool();
		const id = "summary-patch";
		const args = { input };
		const ctx = { cwd } as Parameters<typeof tool.execute>[4];
		const result = await tool.execute(id, args, t.signal, undefined, ctx);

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
	"a failed update retains the successful additions in the summary",
	{ timeout: 15_000 },
	async (t) => {
		const cwd = temporaryDirectory(t);
		const tool = createApplyPatchTool();
		const ctx = { cwd } as Parameters<typeof tool.execute>[4];
		const result = await tool.execute(
			"partial-patch",
			{ input },
			t.signal,
			undefined,
			ctx,
		);
		assert.equal(result.details.status, "partial_failure");
		assert.deepEqual(result.details.result.createdFiles, ["created.txt"]);
		assert.deepEqual(result.details.result.changedFiles, ["created.txt"]);
		assert.match(
			result.content[0]?.type === "text" ? result.content[0].text : "",
			/note\.txt/,
		);
	},
);

test(
	"moves reject aliases of their source without writing or waiting on their own queue",
	{ timeout: 10_000 },
	async (t) => {
		const cwd = temporaryDirectory(t);
		const source = join(cwd, "note.txt");
		writeFileSync(source, before + "\n");
		const tool = createApplyPatchTool();
		const ctx = { cwd } as Parameters<typeof tool.execute>[4];
		const move = (destination: string) =>
			tool.execute(
				"move-" + destination,
				{
					input: [
						"*** Begin Patch",
						"*** Update File: note.txt",
						"*** Move to: " + destination,
						"@@",
						"-" + before,
						"+" + after,
						"*** End Patch",
					].join("\n"),
				},
				t.signal,
				undefined,
				ctx,
			);

		await assert.rejects(move("./note.txt"), /same file/);
		const caseInsensitive = existsSync(join(cwd, "Note.txt"));
		if (caseInsensitive) await assert.rejects(move("Note.txt"), /same file/);
		assert.equal(readFileSync(source, "utf8"), before + "\n");

		const chained = await tool.execute(
			"move-twice",
			{
				input: [
					"*** Begin Patch",
					"*** Update File: note.txt",
					"*** Move to: tmp.txt",
					"@@",
					"-" + before,
					"+" + after,
					"*** Update File: tmp.txt",
					"*** Move to: Tmp.txt",
					"@@",
					"-" + after,
					"+final",
					"*** End Patch",
				].join("\n"),
			},
			t.signal,
			undefined,
			ctx,
		);
		assert.equal(existsSync(source), false);
		assert.equal(
			chained.details.status,
			caseInsensitive ? "partial_failure" : "success",
		);
		assert.equal(
			readFileSync(join(cwd, "Tmp.txt"), "utf8"),
			caseInsensitive ? after + "\n" : "final\n",
		);
	},
);
