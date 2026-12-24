import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	PEER_PROTOCOL,
	peerInboxPath,
	sendPeerMessage,
} from "../src/remote/shepherdr-peer.mjs";

for (const { name, acknowledgement, disconnect, cleanupError, failure } of [
	{
		name: "acknowledged reset",
		acknowledgement: true,
		disconnect: "ECONNRESET",
	},
	{ name: "acknowledged EOF", acknowledgement: true },
	{
		name: "unconfirmed reset",
		disconnect: "ECONNRESET",
		failure: /unconfirmed/,
	},
	{ name: "unconfirmed EOF", failure: /unconfirmed/ },
	{
		name: "mismatched acknowledgement",
		acknowledgement: "wrong-id",
		disconnect: "ECONNRESET",
		failure: /unconfirmed/,
	},
	{
		name: "other socket failure",
		acknowledgement: true,
		disconnect: "ETIMEDOUT",
		failure: /unconfirmed/,
	},
	{
		name: "cleanup failure",
		acknowledgement: true,
		cleanupError: true,
		failure: /cleanup refused/,
	},
]) {
	test(`peer /quit: ${name}`, { timeout: 5000 }, async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "peer-"));
		t.after(() => rm(directory, { recursive: true, force: true }));
		const session = join(directory, "session.jsonl");
		const terminal = {
			pane_id: "t1",
			terminal_id: "t1",
			agent: "pi",
			agent_session: { kind: "path", value: session },
		};
		await writeFile(
			peerInboxPath(session, terminal.terminal_id),
			JSON.stringify({
				protocol: PEER_PROTOCOL,
				port: 1234,
				token: "a".repeat(64),
			}),
		);
		const closed = [];
		const peer = {
			terminal: async () => terminal,
			async closeTerminal(address) {
				closed.push(address);
				if (cleanupError) throw new Error("cleanup refused");
			},
		};

		// Replay both Windows reset and normal EOF regardless of the test host.
		const mock = t.mock.method(net, "createConnection", () => {
			const socket = new EventEmitter();
			socket.setEncoding = () => {};
			socket.destroy = () => {};
			socket.write = (frame) => {
				const { protocol, id } = JSON.parse(frame);
				if (acknowledgement) {
					const reply = {
						protocol,
						id: acknowledgement === true ? id : "wrong-id",
						ok: true,
						command: true,
						closing: true,
					};
					socket.emit("data", JSON.stringify(reply) + "\n");
				}
				if (disconnect)
					socket.emit(
						"error",
						Object.assign(new Error(disconnect), { code: disconnect }),
					);
				else socket.emit("end");
				socket.emit("close", Boolean(disconnect));
			};
			queueMicrotask(() => socket.emit("connect"));
			return socket;
		});
		syncBuiltinESMExports();
		t.after(() => {
			mock.mock.restore();
			syncBuiltinESMExports();
		});

		const receipt = sendPeerMessage(peer, terminal, {
			text: "/quit",
			sender: "parent",
		});
		if (failure) await assert.rejects(receipt, failure);
		else assert.deepEqual(await receipt, { command: true });
		assert.deepEqual(closed, !failure || cleanupError ? ["t1"] : []);
	});
}
