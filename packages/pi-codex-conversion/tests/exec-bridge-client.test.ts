import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
	bridgeReadResponseValidator,
	bridgeTerminateResponseValidator,
	createExecBridgeClient,
	type BridgeReadResponse,
} from "../src/tools/exec/bridge-client.ts";

const read: BridgeReadResponse = {
	chunks: [{ seq: 1, stream: "stdout", chunk: "fixture" }],
	nextSeq: 2,
	exited: false,
	closed: false,
	exitCode: null,
	failure: null,
};

function fixture(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "exec-bridge-protocol-"));
	const scriptPath = join(directory, "bridge.cjs");
	writeFileSync(
		scriptPath,
		[
			"#!/usr/bin/env node",
			"const { createInterface } = require('node:readline');",
			"const lines = createInterface({ input: process.stdin });",
			"const respond = (value) => console.log(JSON.stringify(value));",
			"const read = " + JSON.stringify(read) + ";",
			"let bad;",
			"lines.on('line', (line) => {",
			"  const { request_id, op, malformed } = JSON.parse(line);",
			"  if (malformed === 'envelope') { bad = { request_id, ok: 'yes' }; return; }",
			"  if (malformed === 'read') { bad = { request_id, ok: true, result: { ...read, chunks: [{ seq: 1, stream: 'other', chunk: '' }] } }; return; }",
			"  console.log('\\nbridge log\\n{ syntax\\nnull\\n[]\\n123\\ntrue\\n\"noise\"\\n{}');",
			"  respond({ request_id: 0, ok: 'unsolicited' });",
			"  respond({ request_id: 999, ok: false, error: 'unknown request' });",
			"  if (bad) { respond(bad); bad = undefined; }",
			"  const reply = { request_id, ok: true, error: null, result: op === 'read' ? read : { running: false } };",
			"  if (op === 'shutdown') {",
			"    process.stdout.write(JSON.stringify(reply));",
			"    lines.close();",
			"    process.stdin.destroy();",
			"  } else respond(reply);",
			"});",
			"",
		].join("\n"),
		{ mode: 0o700 },
	);
	const bridge = createExecBridgeClient(() => scriptPath);
	t.after(async () => {
		try {
			await bridge.shutdown();
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
	return bridge;
}

const options = { timeout: 15_000, skip: process.platform === "win32" };

test(
	"bridge ignores uncorrelated noise and returns typed results with a null error",
	options,
	async (t) => {
		const bridge = fixture(t);
		const result: BridgeReadResponse = await bridge.request(
			{ op: "read" },
			bridgeReadResponseValidator,
		);
		assert.deepEqual(result, read);
		assert.deepEqual(
			await bridge.request(
				{ op: "terminate" },
				bridgeTerminateResponseValidator,
			),
			{ running: false },
		);
	},
);

for (const malformed of ["envelope", "read"]) {
	test(
		"only the correlated request rejects for malformed " + malformed,
		options,
		async (t) => {
			const bridge = fixture(t);
			// The helper withholds the bad reply until both requests are pending.
			const bad = bridge.request(
				{ op: "read", malformed },
				bridgeReadResponseValidator,
			);
			const good = bridge.request(
				{ op: "terminate" },
				bridgeTerminateResponseValidator,
			);
			await Promise.all([
				assert.rejects(bad, {
					message: "Shell execution returned a malformed protocol response",
				}),
				good.then((result) => assert.deepEqual(result, { running: false })),
			]);
			assert.deepEqual(
				await bridge.request({ op: "read" }, bridgeReadResponseValidator),
				read,
			);
			await bridge.shutdown();
			await assert.rejects(bridge.request({ op: "read" }), {
				message: "Shell execution is shut down",
			});
		},
	);
}
