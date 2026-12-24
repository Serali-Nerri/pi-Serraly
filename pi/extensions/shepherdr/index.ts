import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isBlockingAgentsCall } from "./src/agents-contract.js";
import { acceptFocus, registerFocusArrivals } from "./src/agents-focus.js";
import { createAgentsTool } from "./src/agents-tool.js";
import { AgentBoard } from "./src/board/host.js";
import { registerAgentController } from "./src/controller.js";
import { registerCoreStatus } from "./src/core/status.js";
import { registerDeveloperDelivery } from "./src/delivery.js";
import { AgentFleet } from "./src/fleet/index.js";
import { registerAgentEventRenderer } from "./src/messages/render.js";
import { registerModeController } from "./src/modes/command.js";
import { createPeerCommands } from "./src/peer-commands.js";
import { registerPeerInbox } from "./src/peer-inbox.js";
import { installAgentProfiles } from "./src/profiles.js";
import { registerSharedAgentContext } from "./src/shared-context-host.js";
import { registerVoiceFocusReceiver } from "./src/voice-handoff.js";
import { registerWorkerRole } from "./src/worker-role.js";
import { registerWorkerService } from "./src/worker-service.js";

const CODE_MODE_PACKAGE = "@thelya/pi-codex-conversion";
const CODE_MODE_MODULE = `${CODE_MODE_PACKAGE}/code-mode`;

export default async function shepherdrExtension(
	pi: ExtensionAPI,
): Promise<void> {
	registerCoreStatus(pi);
	const workerRole = registerWorkerRole(pi);

	await installAgentProfiles();
	registerDeveloperDelivery(pi);
	const peerCommands = createPeerCommands(pi);
	const fleet = new AgentFleet(pi);
	registerFocusArrivals(pi);
	registerVoiceFocusReceiver(pi, (ctx, pane, request) =>
		acceptFocus(pi, ctx, fleet, pane, request),
	);
	const board = AgentBoard.create(pi, fleet);
	const sharedContext = await registerSharedAgentContext(pi, fleet, board);
	registerPeerInbox(
		pi,
		peerCommands,
		fleet,
		(ctx) => board.promptCatchup(ctx),
		(ctx) => workerRole.isWorker(ctx.sessionManager),
	);
	registerWorkerService(pi, fleet, sharedContext, board, workerRole);
	const tool = createAgentsTool(fleet, sharedContext, board, pi, peerCommands);

	registerAgentEventRenderer(pi);
	pi.registerTool(tool);
	await registerAgentsInCodeMode(pi, tool);
	const modes = registerModeController(pi);
	registerAgentController(pi, fleet, peerCommands, modes);
}

async function registerAgentsInCodeMode(
	pi: ExtensionAPI,
	tool: ReturnType<typeof createAgentsTool>,
) {
	try {
		const { adaptToolForCodeMode, registerCodeModeExtensionTools } =
			await import("@thelya/pi-codex-conversion/code-mode");
		const registration = registerCodeModeExtensionTools(pi, () => [
			adaptToolForCodeMode(
				{ ...tool, description: "Delegate to persistent agents; returns text" },
				{
					prepareInput: (input) => (input === undefined ? {} : input),
					blocking: isBlockingAgentsCall,
					discovery: "empty",
				},
			),
		]);
		pi.on("session_shutdown", () => {
			registration.unregister();
		});
		return registration;
	} catch (error) {
		if (isMissingCodeModeExtension(error)) return undefined;
		throw error;
	}
}

function isMissingCodeModeExtension(error: unknown): boolean {
	if (
		!error ||
		typeof error !== "object" ||
		!("code" in error) ||
		!("message" in error) ||
		typeof error.message !== "string"
	) {
		return false;
	}
	if (
		error.code !== "ERR_MODULE_NOT_FOUND" &&
		error.code !== "MODULE_NOT_FOUND"
	) {
		return false;
	}
	const missing = error.message.match(
		/Cannot find (?:package|module) ['"]([^'"]+)['"]/,
	)?.[1];
	return missing === CODE_MODE_PACKAGE || missing === CODE_MODE_MODULE;
}
