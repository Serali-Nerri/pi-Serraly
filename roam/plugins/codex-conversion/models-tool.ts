import { MODELS_DESCRIPTION } from "./shared/tool-copy.ts";
import { modelParameters, runModels } from "./shared/models-tool.ts";
import {
	arr,
	bool,
	lit,
	map,
	nul,
	num,
	obj,
	opt,
	recursive,
	str,
	union,
	agentTool,
	unknown,
	type Context,
	type JsonValue,
} from "@earendil-works/pi-roam/v1";
import type { ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { PccSettingsKind } from "./contract.ts";

const parameters = modelParameters({
	arr,
	bool,
	lit,
	map,
	nul,
	num,
	obj,
	opt,
	recursive,
	str,
	union,
});
export function modelsTool(
	authorize: (api: ToolExecutionApi, context: Context) => Promise<unknown>,
) {
	return defineTool({
		name: agentTool(PccSettingsKind.name, "models"),
		description: MODELS_DESCRIPTION,
		parameters,
		structuredOutputSchema: unknown(),
		replay: "unsafe",
		async execute(args, api, context) {
			const signal = context.abortSignal;
			signal?.throwIfAborted();
			await authorize(api, context);
			const { result, text, isError, usage } = await runModels(
				api.models,
				args,
				String(api.conversationId),
				signal,
			);
			return {
				output: [{ type: "text" as const, text }],
				...(isError
					? { isError: true }
					: {
							structuredOutput: JSON.parse(JSON.stringify(result)) as JsonValue,
						}),
				...(usage ? { usage } : {}),
			};
		},
	});
}
