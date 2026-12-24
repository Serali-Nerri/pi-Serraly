import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	type ExtensionContext,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { Runtime } from "psychoscript";
import { NOTEBOOK_DATA_FILE } from "../src/shared/notebook-file.ts";
import {
	LoadedNotebook,
	type NotebookFiles,
} from "../src/shared/notebook-session.ts";
import { prepareCodeModeToolInput } from "../src/tools/code-mode/tool-input.ts";
import { PsychoscriptCodeClient } from "../src/tools/psychoscript-mode/client.ts";
import { VmStore } from "../src/tools/vm-mode/store.ts";

test("refresh respects project deletions and saves only this chat's changes", async () => {
	let data = '{"old":1,"keep":10,"drop":2}';
	const files: NotebookFiles = {
		async read(path) {
			return path === NOTEBOOK_DATA_FILE ? data : undefined;
		},
		async write(path, text) {
			assert.equal(path, NOTEBOOK_DATA_FILE);
			data = text;
		},
	};
	const session = Runtime.make({ globals: () => ({}) }).experimental.session();
	const notebook = new LoadedNotebook();
	const store = new VmStore();
	await notebook.refresh(session, store, files);
	assert.equal(store.get("old"), "1");

	data = '{"keep":20,"drop":2}';
	await notebook.refresh(session, store, files);
	assert.deepEqual(store.snapshot(), { keep: "20", drop: "2" });

	store.set("extra", "3");
	store.set("drop", undefined);
	data = '{"keep":30,"drop":2}';
	await notebook.refresh(session, store, files);
	assert.deepEqual(store.snapshot(), { keep: "30", extra: "3" });

	data = '{"keep":40,"drop":2}';
	await notebook.save(store, files);
	assert.deepEqual(JSON.parse(data), { keep: 40, extra: 3 });
});

test(
	"switching the notebook keeps project and session values separate without resetting bindings",
	{ timeout: 15_000 },
	async (t) => {
		const cwd = mkdtempSync(join(tmpdir(), "notebook-"));
		let enabled = false;
		const client = new PsychoscriptCodeClient({
			agentDir: cwd,
			maxHeapMiB: 1024,
			prepareToolInput: prepareCodeModeToolInput,
			usesNotebook: () => enabled,
		});
		t.after(async () => {
			await client.shutdown();
			rmSync(cwd, { recursive: true, force: true });
		});
		const sessionManager: ExtensionContext["sessionManager"] =
			SessionManager.inMemory(cwd);
		const context = {
			cwd,
			extensionContext: { sessionManager } as ExtensionContext,
		};
		const run = async (source: string) => {
			const result = await client.execute(source, context, t.signal);
			assert.equal(result.kind, "result");
			assert.equal(result.errorText, undefined);
			return result.contentItems;
		};
		await run('const n = 2; store("key", 1); store("private", true)');
		enabled = true;
		await run('store("key", n)');
		const file = join(cwd, NOTEBOOK_DATA_FILE);
		assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { key: 2 });
		enabled = false;
		assert.deepEqual(await run('text(load("key"))'), [
			{ type: "input_text", text: "1" },
		]);
		enabled = true;
		assert.deepEqual(await run('text(load("key"))'), [
			{ type: "input_text", text: "2" },
		]);
	},
);
