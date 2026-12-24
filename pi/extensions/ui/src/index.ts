import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { registerActivityCompletion } from "./activity-completion.js";
import { createUiConfig, type UiConfig } from "./config.js";
import { installFooter } from "./footer.js";
import { showSettings } from "./panel.js";
import { registerSessionTitle } from "./session-title.js";
import { installSticky } from "./sticky.js";
import { installThinking } from "./thinking.js";

export default function piUi(pi: ExtensionAPI): void {
	const completion = registerActivityCompletion(pi);
	const sessionTitle = registerSessionTitle(pi);
	let tui: TUI | undefined;
	let store: ReturnType<typeof createUiConfig> | undefined;
	let settings: Readonly<UiConfig>;
	const getConfig = () => settings;
	let thinking: ReturnType<typeof installThinking> | undefined;
	let sticky: ReturnType<typeof installSticky> | undefined;
	let unmountFooter: (() => void) | undefined;
	const render = (): void => tui?.requestRender();

	function stop(): void {
		sessionTitle.stop();
		completion.stop();
		sticky?.dispose();
		sticky = undefined;
		thinking?.dispose();
		thinking = undefined;
		unmountFooter?.();
		unmountFooter = undefined;
		tui = undefined;
	}

	pi.on("session_start", (_event, ctx) => {
		stop();
		if (!ctx.hasUI || ctx.mode !== "tui") return;
		const { ui } = ctx;
		store = createUiConfig();
		settings = store.get();
		const getTheme = () => ui.theme;
		completion.start();
		try {
			thinking = installThinking(pi, {
				getConfig,
				getTheme,
				requestRender: render,
			});
			thinking.restore(ctx.sessionManager.getBranch());
		} catch (error) {
			thinking?.dispose();
			thinking = undefined;
			ui.notify(
				`pi-ui: Thinking disabled: ${error instanceof Error ? error.message : String(error)}`,
				"warning",
			);
		}
		try {
			sticky = installSticky({
				getTui: () => tui,
				getTheme,
				enabled: () => settings.stickyUserMessage,
				onUnavailable: () =>
					ui.notify(
						"pi-ui: Sticky message disabled because the transcript layout is unsupported.",
						"warning",
					),
			});
		} catch (error) {
			ui.notify(
				`pi-ui: Sticky message disabled: ${error instanceof Error ? error.message : String(error)}`,
				"warning",
			);
		}
		unmountFooter = installFooter(pi, ctx, (mounted) => {
			tui = mounted;
			sticky?.refresh();
		});
		sessionTitle.start(ctx, getConfig);
	});
	pi.on("session_tree", (_event, ctx) => {
		thinking?.restore(ctx.sessionManager.getBranch());
		sticky?.refresh();
		render();
	});
	pi.on("session_compact", (_event, ctx) => {
		thinking?.restore(ctx.sessionManager.getBranch());
		sticky?.refresh();
		render();
	});
	pi.on("session_shutdown", stop);
	pi.registerCommand("ui", {
		description: "Configure Pi UI and automatic session names",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI || ctx.mode !== "tui") {
				ctx.ui.notify("/ui requires TUI mode", "warning");
				return;
			}
			const config = (store ??= createUiConfig());
			await showSettings(
				ctx.ui,
				config,
				() => {
					settings = config.get();
					thinking?.refresh();
					sticky?.refresh();
					sessionTitle.refresh();
					render();
				},
				ctx.modelRegistry.getAvailable(),
			);
		},
	});
}
