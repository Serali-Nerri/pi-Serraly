import type { JsonObject } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { obj } from "@earendil-works/pi-schema";
import { serializeBoardToolResult } from "@howaboua/agent-comms-core/response";
import {
	BoardNestedParameters,
	BoardParameters,
	parseBoardRequest,
} from "../contract.js";
import { ACTION_HELP, BOARD_DESCRIPTION } from "../../shared/tool-copy.js";
import type { BoardRuntime } from "./coordinator.js";

function createBoardTool(board: BoardRuntime) {
	return defineTool({
		name: "board",
		label: "Message board",
		description: `${BOARD_DESCRIPTION}. ${ACTION_HELP}`,
		parameters: BoardParameters,
		outputSchema: { ...obj({}, { open: true }), additionalProperties: true },
		prepareArguments: parseBoardRequest,
		executionMode: "sequential",
		async execute(
			id,
			params: ReturnType<typeof parseBoardRequest>,
			signal,
			_onUpdate,
			ctx,
		) {
			signal?.throwIfAborted();
			const value = await board.execute(ctx, params, id);
			if (!value || typeof value !== "object" || Array.isArray(value))
				throw new Error(
					"Invalid Board result. Reread before retrying a write.",
				);
			const text = serializeBoardToolResult(value, params.action);
			// Only the bounded public projection may reach scripts, not the raw acknowledgement.
			const structuredContent: JsonObject = JSON.parse(text);
			return {
				content: [{ type: "text", text }],
				structuredContent,
				details: {},
			};
		},
	});
}

export async function activateBoard(pi: ExtensionAPI, runtime: BoardRuntime) {
	const tool = createBoardTool(runtime);
	pi.registerTool(tool);
	try {
		const { adaptToolForCodeMode, registerCodeModeExtensionTools } =
			await import("@thelya/pi-codex-conversion/code-mode");
		const registration = registerCodeModeExtensionTools(
			pi,
			() => [
				adaptToolForCodeMode(
					{
						...tool,
						description: BOARD_DESCRIPTION,
						parameters: BoardNestedParameters,
					},
					{
						discovery: "empty",
						deferLoading: true,
						inputOptional: true,
					},
				),
			],
			{ isActive: (ctx) => runtime.enabled(ctx) },
		);
		runtime.setToolRefresh(() => registration.refresh());
		pi.on("session_shutdown", () => registration.unregister());
	} catch (error) {
		if (!isMissingCodeModeModule(error)) throw error;
		if (
			error instanceof Error &&
			"code" in error &&
			error.code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
		)
			throw new Error(
				"Board tools need a newer Codex Conversion. Ask the user to update it.",
				{ cause: error },
			);
	}
}

function isMissingCodeModeModule(error: unknown) {
	if (!(error instanceof Error) || !("code" in error)) return false;
	const name = "@thelya/pi-codex-conversion";
	if (error.code === "ERR_PACKAGE_PATH_NOT_EXPORTED")
		return (
			error.message.includes(name) && error.message.includes("./code-mode")
		);
	if (
		error.code !== "ERR_MODULE_NOT_FOUND" &&
		error.code !== "MODULE_NOT_FOUND"
	)
		return false;
	const missing = error.message.match(
		/Cannot find (?:package|module) ['"]([^'"]+)['"]/,
	)?.[1];
	return missing === name || missing === `${name}/code-mode`;
}
