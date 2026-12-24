import {
	getSelectListTheme,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { SelectList } from "@earendil-works/pi-tui";
import { object } from "../core/protocol.js";
import type { AgentFleet } from "../fleet/index.js";
import type { SwarmMember } from "./swarm-view.js";

// Window addresses use the viewer's aliases, not the controller's.
export function workerPeek(
	ctx: ExtensionContext,
	fleet: AgentFleet,
	source: string,
	verify: (worker: SwarmMember) => Promise<void>,
) {
	let viewer: string | undefined;
	async function choose() {
		const hosts = fleet.statuses().filter((m) => m.status === "connected");
		if (hosts.length === 1) return hosts[0]!.id;
		if (!hosts.length) throw new Error("No connected Herdr machines.");
		return ctx.ui.custom<string | undefined>(
			(_tui, _theme, _keys, done) => {
				const list = new SelectList(
					hosts.map((m) => ({
						value: m.id,
						label: "Herdr window · " + (m.label ?? m.id),
					})),
					8,
					getSelectListTheme(),
				);
				list.onSelect = (item) => done(item.value);
				list.onCancel = () => done(undefined);
				return list;
			},
			{ overlay: true, overlayOptions: { width: 48 } },
		);
	}
	return async (worker: SwarmMember, signal: AbortSignal) => {
		viewer ??= await choose();
		if (!viewer || signal.aborted) return;
		try {
			const windowHost = fleet.connected(viewer);
			const local = fleet.connected();
			const windowId = windowHost.local
				? fleet.localMachine()
				: windowHost.machine;
			const machines = await windowHost.client.machines();
			function address(id: string, terminal: string) {
				if (id === windowId) return terminal;
				const machine = machines.find(
					(m) => m.id === id && m.state === "connected",
				);
				if (!machine)
					throw new Error(
						"The Herdr window needs a connection to this machine.",
					);
				return machine.name + "/" + terminal;
			}
			const target = fleet.connected(worker.machine);
			const destination = address(
				target.local ? fleet.localMachine() : target.machine,
				worker.terminal,
			);
			const coordinator = address(fleet.localMachine(), source);
			async function app(...args: string[]) {
				const result = object(
					await local.client.core.request(
						"machine.exec",
						{
							argv: ["herdr-app", ...args],
							timeout: 5,
							...(windowHost.local ? {} : { on: windowId }),
						},
						{ timeoutMs: 7000, signal },
					),
				);
				if (result["code"] !== 0 || typeof result["stdout"] !== "string")
					throw new Error("Could not reach the selected Herdr window.");
				return object(
					JSON.parse(Buffer.from(result["stdout"], "base64").toString()),
				);
			}
			await verify(worker);
			if ((await app("status"))["agent"] !== coordinator)
				throw new Error("Select the Herdr window showing this board.");
			await app("do", "terminal.peek", "--terminal", destination);
		} catch (error) {
			viewer = undefined;
			throw error;
		}
	};
}
