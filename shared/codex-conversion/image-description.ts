import type {
	Api,
	Model,
	Usage,
	Context,
	ModelsSimpleStreamOptions,
	AssistantMessage,
	ImageContent,
} from "@earendil-works/pi-ai";

export type ImageDescriptionResult =
	| { description: string; usage: Usage }
	| { error: string; usage: Usage };

export function isImageDescriptionModel(
	model: Model<Api> | undefined,
): model is Model<Api> {
	// Pi virtual models can choose another provider at request time.
	return (
		!!model &&
		model.api !== "pi-virtual" &&
		Array.isArray(model.input) &&
		model.input.includes("image")
	);
}

export async function describeImage(
	image: Pick<ImageContent, "mimeType" | "data">,
	destination: string,
	signal: AbortSignal | undefined,
	complete: (
		context: Context,
		options: ModelsSimpleStreamOptions,
	) => Promise<AssistantMessage>,
): Promise<ImageDescriptionResult> {
	const response = await complete(
		{
			systemPrompt:
				"Describe this image in detail. Output only the image description, no other commentary.",
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: "Describe the image" },
						{ type: "image", data: image.data, mimeType: image.mimeType },
					],
					timestamp: Date.now(),
				},
			],
		},
		{
			...(signal ? { signal } : {}),
			cacheRetention: "none",
			disableContinuation: true,
		},
	);
	const { usage } = response;
	if (response.stopReason === "aborted")
		return { error: "Image description cancelled", usage };
	if (response.stopReason !== "stop")
		return {
			error: `Image description failed on ${destination}. Check the model and its credentials.`,
			usage,
		};
	const description = response.content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("\n")
		.trim();
	return description
		? { description, usage }
		: {
				error: `Image description returned no text from ${destination}`,
				usage,
			};
}
