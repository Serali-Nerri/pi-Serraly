import { MODELS_DESCRIPTION } from "../../shared/tool-copy.ts";
import { modelParameters, runModels } from "../../shared/models-tool.ts";
import type { JsonRepresentation } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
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
	compile,
	type Static,
} from "@earendil-works/pi-schema";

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
function compileRequestValidator() {
	return compile(parameters);
}

let compiledRequest: ReturnType<typeof compileRequestValidator> | undefined;

function getRequestValidator() {
	return (compiledRequest ??= compileRequestValidator());
}

export const modelsTool = defineTool({
	name: "models",
	label: "Models",
	description: MODELS_DESCRIPTION,
	defaultActive: false,
	parameters,
	prepareArguments(input) {
		if (!getRequestValidator().check(input))
			throw new Error(
				"Invalid models arguments. Call tools.models({}) for the exact arguments and available models.",
			);
		return input;
	},
	async execute(_id, args: Static<typeof parameters>, signal, _update, ctx) {
		const { result, text, isError, usage } = await runModels(
			ctx.modelRegistry,
			args,
			ctx.sessionManager.getSessionId(),
			signal,
		);
		const structuredContent: JsonRepresentation<typeof result> = result;
		return {
			content: [{ type: "text", text }],
			details: {},
			...(isError ? {} : { structuredContent }),
			...(isError ? { isError: true } : {}),
			...(usage ? { usage } : {}),
		};
	},
});
