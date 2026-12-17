import assert from "node:assert/strict";
import test from "node:test";
import { TsCompiler } from "../src/tools/ts-mode/compiler.ts";
import { loadTsRuntime } from "../src/tools/ts-mode/runtime.ts";

test("TS Notebook tolerates implicit any parameters only in the current cell and preserves strict inference", async (t) => {
	const cwd = process.cwd();
	const compiler = new TsCompiler(await loadTsRuntime(cwd), { cwd });
	t.after(() => compiler.close());

	const callback = 'JSON.parse("[1]").map(value => value + 1);';
	const cell = await compiler.compile({
		mode: "live",
		baselineDeclarations: "",
		source: [
			callback,
			"const items = []; items.push(1);",
			'let label = null; label = "ready";',
		].join("\n"),
	});
	if (!cell.ok) assert.fail(JSON.stringify(cell.diagnostics));

	const mixed = await compiler.compile({
		mode: "isolated",
		baselineDeclarations: "",
		source: [
			callback,
			"const count: number = false;",
			'const key: string = "missing";',
			"const data = { count }; data[key];",
		].join("\n"),
	});
	assert.equal(mixed.ok, false);
	assert.deepEqual(
		mixed.diagnostics.map((d) => d.code),
		[2322, 7053],
	);

	const saved = await compiler.compile({
		baselineDeclarations: "declare function saved(value): void;",
		source: callback,
	});
	assert.equal(saved.ok, false);
	assert.deepEqual(
		saved.diagnostics.map((d) => d.code),
		[7006],
	);
});
