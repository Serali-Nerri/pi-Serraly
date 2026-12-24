import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerApplyPatchDisplayBroker } from "../tools/apply-patch/display-broker.ts";
import { registerPccCommand } from "../ui/settings/command.ts";
import { registerCodexCodeMode } from "../adapter/code-mode.ts";
import { registerPccPersistent } from "../adapter/persistent.ts";
import {
	registerToolkitContextHost,
	registerToolkitToolLayout,
} from "../provider-capabilities.ts";
import { registerCodexEvents } from "./events.ts";
import { registerNotebookCommand } from "../notebook/command.ts";
import { createCodexExtensionRuntime } from "./runtime.ts";
import { registerCodexTools } from "./tools.ts";
import { registerCodexUi } from "./ui.ts";
import { registerProtectedAuthClient } from "../tools/code-mode/protected-output.ts";
import { registerToolkitDeveloperMessageBroker } from "./developer-delivery.ts";
import { registerNotesMigrationGuard } from "./notes-migration.ts";

export async function registerCodexConversion(pi: ExtensionAPI): Promise<void> {
	registerNotesMigrationGuard(pi);
	registerApplyPatchDisplayBroker(pi);
	const runtime = createCodexExtensionRuntime(pi);
	const codeMode = await registerCodexCodeMode(pi, runtime);
	try {
		const tools = registerCodexTools(pi, runtime);
		const ui = registerCodexUi(pi, runtime);
		registerPccCommand(pi, runtime.state, (config, previousConfig) => {
			if (
				config.notebook.enabled !== previousConfig.notebook.enabled ||
				config.notebook.maxHeapMiB !== previousConfig.notebook.maxHeapMiB
			)
				runtime.state.bindingStatus = undefined;
			tools.applyConfig(config);
			ui.renderBackgroundWidget();
		});
		registerNotebookCommand(pi, runtime.state);
		registerPccPersistent(pi, runtime.state);
		registerCodexEvents(pi, runtime, ui, codeMode);
		registerProtectedAuthClient(pi);
		registerToolkitDeveloperMessageBroker(pi, runtime.state);
		pi.on("session_shutdown", registerToolkitContextHost(pi));
		pi.on("session_shutdown", registerToolkitToolLayout(pi, runtime.state));
	} catch (registrationError) {
		try {
			await codeMode.shutdown();
		} catch (shutdownError) {
			throw new AggregateError(
				[registrationError, shutdownError],
				"Codex conversion registration and Code Mode cleanup failed",
			);
		}
		throw registrationError;
	}
}
