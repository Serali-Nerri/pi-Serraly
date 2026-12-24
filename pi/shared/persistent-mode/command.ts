import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { persistentSelected, selectPersistent } from "./selection.ts";
import { registerPersistentSleep } from "./sleep.ts";

const STATUS = "codex-persistent";

/** `/persistent`, its status and the sleep tool, for the extension that owns them. */
export function registerPersistentCommand(
	pi: ExtensionAPI,
	options: {
		description: string;
		/** False: the other extension owns them. Asked when a session starts. */
		owns(): boolean;
		supports(ctx: ExtensionContext): boolean;
		/** Tries to make it possible. Resolves to what it did, or undefined after saying why not. */
		enable(ctx: ExtensionContext): Promise<string | undefined>;
		changed(ctx: ExtensionContext): void;
	},
): void {
	const refreshSleep = registerPersistentSleep(pi);
	let owner = false;
	const refresh = (ctx: ExtensionContext) => {
		if (!owner) return;
		const selected = persistentSelected(ctx);
		const active = selected && options.supports(ctx);
		refreshSleep(active);
		if (!ctx.hasUI) return;
		ctx.ui.setStatus(
			STATUS,
			selected
				? ctx.ui.theme.fg(
						active ? "accent" : "dim",
						active ? "Persistent" : "Persistent paused",
					)
				: undefined,
		);
	};
	pi.on("session_start", (_, ctx) => {
		// Both extensions are loaded now. Two commands of one name would both get a number.
		// Later sessions of the same process find our own command.
		owner ||= options.owns();
		if (!owner) return;
		pi.registerCommand("persistent", {
			description: options.description,
			getArgumentCompletions: (prefix) =>
				["on", "off"]
					.filter((value) => value.startsWith(prefix.trim().toLowerCase()))
					.map((value) => ({ value, label: value })),
			handler: async (args, ctx) => {
				if (!ctx.isIdle()) {
					ctx.ui.notify(
						"Stop the current turn before changing Persistent mode.",
						"warning",
					);
					return;
				}
				const arg = args.trim();
				const choice = arg.toLowerCase();
				const selected = persistentSelected(ctx);
				const enabled = arg ? choice !== "off" : !selected;
				let note = "";
				if (enabled && !options.supports(ctx)) {
					const did = await options.enable(ctx);
					if (did === undefined) return;
					note = did + " · ";
				}
				if (enabled !== selected) {
					selectPersistent(pi, ctx, enabled);
					options.changed(ctx);
					refresh(ctx);
				}
				ctx.ui.notify(`${note}Persistent ${enabled ? "on" : "off"}`, "info");
				if (arg && choice !== "on" && choice !== "off") pi.sendUserMessage(arg);
			},
		});
		refresh(ctx);
	});
	pi.on("model_select", (_, ctx) => refresh(ctx));
	pi.on("session_tree", (_, ctx) => refresh(ctx));
	pi.on("session_shutdown", (_, ctx) => {
		if (owner && ctx.hasUI) ctx.ui.setStatus(STATUS, undefined);
	});
}
