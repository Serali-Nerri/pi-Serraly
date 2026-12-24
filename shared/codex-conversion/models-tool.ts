import {
	MODEL_ID,
	CLASSIFIER_IMAGES,
	IMAGE_ASPECT_RATIO,
	IMAGE_SIZE,
} from "./tool-copy.ts";
import type { Models, JsonValue } from "@earendil-works/pi-ai";
import type { Schema, Static } from "@earendil-works/pi-schema";

type ModelSchemaBuilders = Pick<
	typeof import("@earendil-works/pi-schema"),
	"bool" | "map" | "nul" | "obj" | "opt" | "recursive" | "union"
> & {
	arr<T>(items: Schema<T>): Schema<T[]>;
	num(): Schema<number>;
	str(options?: { pattern: string }): Schema<string>;
	lit<T extends string>(value: T): Schema<T>;
};
type ModelsRegistry = Pick<
	Models,
	"classify" | "generateImages" | "getModelOfType" | "getAvailableOfType"
>;

export function modelParameters({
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
}: ModelSchemaBuilders) {
	const jsonValue = recursive<JsonValue>("model-state", (self) =>
		union([nul(), bool(), num(), str(), arr(self), map(self)]),
	);
	const imageBlock = obj({ type: lit("image"), mimeType: str(), data: str() });
	const textBlock = obj({ type: lit("text"), text: str() });
	const question = union([
		obj({
			type: lit("choice"),
			instructions: str(),
			criteria: { ...map(str()), minProperties: 1 },
		}),
		obj({
			type: lit("score"),
			instructions: str(),
			criteria: { ...arr(str()), minItems: 1 },
		}),
		obj({
			type: lit("bool"),
			instructions: str(),
			criteria: obj({ true: str(), false: str() }),
		}),
	]);
	const modelId = {
		...str({ pattern: "^[^/\\s]+/\\S+$" }),
		description: MODEL_ID,
	};
	const classify = obj({
		action: lit("classify"),
		model: modelId,
		state: map(jsonValue),
		questions: { ...map(question), minProperties: 1 },
		images: opt({ ...arr(imageBlock), description: CLASSIFIER_IMAGES }),
	});
	const generateImages = obj({
		action: lit("generate_images"),
		model: modelId,
		input: { ...arr(union([textBlock, imageBlock])), minItems: 1 },
		aspectRatio: opt({
			...str({ pattern: "\\S" }),
			description: IMAGE_ASPECT_RATIO,
		}),
		size: opt({ ...str({ pattern: "\\S" }), description: IMAGE_SIZE }),
	});
	return union([obj({}), classify, generateImages]);
}

export async function runModels(
	registry: ModelsRegistry,
	args: Static<ReturnType<typeof modelParameters>>,
	sessionId: string,
	signal?: AbortSignal,
) {
	signal?.throwIfAborted();
	if (!("action" in args)) {
		const result = await discover(registry, signal);
		return {
			result,
			text: JSON.stringify(result),
			isError: false,
			usage: undefined,
		};
	}
	const options = {
		...(signal ? { signal } : {}),
		sessionId,
	};
	const result =
		args.action === "classify"
			? await registry.classify(
					resolveModel(registry, "classifier", args.model),
					{
						state: args.state,
						questions: args.questions,
						...(args.images ? { images: args.images } : {}),
					},
					options,
				)
			: await registry.generateImages(
					resolveModel(registry, "image", args.model),
					{ input: args.input },
					{
						...options,
						...(args.aspectRatio === undefined
							? {}
							: { aspectRatio: args.aspectRatio }),
						...(args.size === undefined ? {} : { size: args.size }),
					},
				);
	const isError = result.stopReason !== "stop";
	const text = isError
		? result.errorMessage ||
			(result.stopReason === "aborted"
				? "Model request cancelled"
				: "Model request failed")
		: "answers" in result
			? "Classification complete"
			: "Image generation complete";
	// Failed calls can still be billable.
	return { result, text, isError, usage: result.usage };
}

async function discover(registry: ModelsRegistry, signal?: AbortSignal) {
	const options = signal ? { signal } : undefined;
	const [classifiers, images] = await Promise.all([
		registry.getAvailableOfType("classifier", undefined, options),
		registry.getAvailableOfType("image", undefined, options),
	]);
	const modelIds = (models: readonly { provider: string; id: string }[]) =>
		[...new Set(models.map(({ provider, id }) => provider + "/" + id))].sort();
	return {
		classify: {
			arguments:
				'{ action: "classify", model: string, state: JSON object, questions: Record<string, Question>, images?: Image[] }',
			models: modelIds(classifiers),
		},
		generate_images: {
			arguments:
				'{ action: "generate_images", model: string, input: (Text | Image)[], aspectRatio?: string, size?: string }',
			models: modelIds(images),
		},
		Question: [
			'{ type: "choice", instructions: string, criteria: Record<string, string> }',
			'{ type: "score", instructions: string, criteria: string[] }',
			'{ type: "bool", instructions: string, criteria: { true: string, false: string } }',
		],
		Text: '{ type: "text", text: string }',
		Image: '{ type: "image", mimeType: string, data: base64 string }',
		notes:
			"Use the exact provider/id. Supply at least one question and at least one criterion for choice or score. Image input, aspectRatio (e.g. 16:9), and size (e.g. 2K) depend on the model. Image generation needs at least one input block.",
	};
}

function resolveModel<T extends "classifier" | "image">(
	registry: ModelsRegistry,
	type: T,
	id: string,
) {
	const separator = id.indexOf("/");
	const model = registry.getModelOfType(
		type,
		id.slice(0, separator),
		id.slice(separator + 1),
	);
	if (!model)
		throw new Error(
			"Unknown " +
				type +
				" model " +
				JSON.stringify(id) +
				". Call tools.models({}) for available models.",
		);
	return model;
}
