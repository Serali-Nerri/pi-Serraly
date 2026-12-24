import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { registerCodexContextBriefing } from "../context-briefings.ts";
import { registerPersistentCommand } from "../shared/persistent-mode/command.ts";
import { createPersistentContext } from "../shared/persistent-mode/context.ts";
import {
	nativePersistent,
	registerPersistentHost,
} from "../shared/persistent-mode/owner.ts";
import {
	isAdapterRuntime,
	resolveAdapterRuntimePlanForState,
} from "./activation/runtime-plan.ts";
import type { AdapterState } from "./activation/state.ts";

/** Persistent on every model PCC works with, and on Astra where only the Codex provider does. */
export function registerPccPersistent(
	pi: ExtensionAPI,
	state: AdapterState,
): void {
	const native = nativePersistent(pi);
	// A Codex provider from before this split brings the command itself.
	let hosts = true;
	const supports = (ctx: ExtensionContext) =>
		isAdapterRuntime(resolveAdapterRuntimePlanForState(ctx, state)) ||
		native.supports(ctx);
	const record = createPersistentContext(pi, (ctx) =>
		hosts ? supports(ctx) : undefined,
	);
	const off = [
		registerPersistentHost(pi, () => hosts),
		registerCodexContextBriefing(pi, async (ctx, _window, messages) => {
			if (messages) await record(ctx, messages);
		}),
	];
	pi.on("session_shutdown", () => {
		for (const dispose of off) dispose();
	});
	registerPersistentCommand(pi, {
		description: "Toggle Persistent mode, set on or off, or start a task",
		owns: () =>
			(hosts = !pi.getCommands().some(({ name }) => name === "persistent")),
		supports,
		changed: native.changed,
		async enable(ctx) {
			ctx.ui.notify(
				"PCC is off for this model. Turn it on in /pcc to use Persistent mode.",
				"warning",
			);
			return undefined;
		},
	});
}
