import assert from "node:assert/strict";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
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

function movePatch(source: string, destination: string) {
	return [
		"*** Begin Patch",
		"*** Update File: " + source,
		"*** Move to: " + destination,
		"@@",
		"-" + before,
		"+" + after,
		"*** End Patch",
	].join("\n");
}

test(
	"an equivalent move edits in place and a chained rename changes the filename's case",
	{ timeout: 10_000 },
	async (t) => {
		const cwd = temporaryDirectory(t);
		const source = join(cwd, "note.txt");
		writeFileSync(source, before + "\n");
		const tool = createApplyPatchTool();
		const ctx = { cwd } as Parameters<typeof tool.execute>[4];
		const edited = await tool.execute(
			"edit",
			{ input: movePatch("note.txt", "./note.txt") },
			t.signal,
			undefined,
			ctx,
		);
		assert.equal(edited.details.status, "success");
		assert.deepEqual(edited.details.result.changedFiles, ["note.txt"]);
		assert.deepEqual(edited.details.result.movedFiles, []);
		assert.equal(readFileSync(source, "utf8"), after + "\n");

		const chained = await tool.execute(
			"move-twice",
			{
				input: [
					"*** Begin Patch",
					"*** Update File: note.txt",
					"*** Move to: tmp.txt",
					"@@",
					"-" + after,
					"+intermediate",
					"*** Update File: tmp.txt",
					"*** Move to: Tmp.txt",
					"@@",
					"-intermediate",
					"+final",
					"*** End Patch",
				].join("\n"),
			},
			t.signal,
			undefined,
			ctx,
		);
		assert.equal(chained.details.status, "success");
		assert.deepEqual(chained.details.result.movedFiles, [
			"note.txt -> tmp.txt",
			"tmp.txt -> Tmp.txt",
		]);
		assert.deepEqual(readdirSync(cwd), ["Tmp.txt"]);
		assert.equal(readFileSync(join(cwd, "Tmp.txt"), "utf8"), "final\n");
	},
);

test(
	"moving between a file and a symlink alias in either direction leaves both intact",
	{ timeout: 10_000 },
	async (t) => {
		const cwd = temporaryDirectory(t);
		const tool = createApplyPatchTool();
		const ctx = { cwd } as Parameters<typeof tool.execute>[4];
		const source = "data/note.txt";
		mkdirSync(join(cwd, "data"));
		writeFileSync(join(cwd, source), before + "\n");
		const directoryLink = process.platform === "win32";
		const alias = directoryLink ? "alias/note.txt" : "alias";
		if (directoryLink)
			symlinkSync(join(cwd, "data"), join(cwd, "alias"), "junction");
		else symlinkSync(source, join(cwd, "alias"));

		for (const input of [movePatch(source, alias), movePatch(alias, source)]) {
			await assert.rejects(
				tool.execute("alias", { input }, t.signal, undefined, ctx),
				/same file/,
			);
			assert.ok(lstatSync(join(cwd, "alias")).isSymbolicLink());
			assert.equal(readFileSync(join(cwd, source), "utf8"), before + "\n");
			assert.equal(readFileSync(join(cwd, alias), "utf8"), before + "\n");
		}
	},
);
