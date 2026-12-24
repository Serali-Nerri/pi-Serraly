import {
	describeImage,
	isImageDescriptionModel,
	type ImageDescriptionResult,
} from "../../shared/image-description.ts";
export { isImageDescriptionModel };
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type {
	CodexConversionConfig,
	ImageDescriptionModel,
} from "../../adapter/activation/config.ts";
import type { ViewedImage } from "./output.ts";

export type DescribeImage = (
	image: ViewedImage,
	ctx: ExtensionContext,
	signal?: AbortSignal,
) => Promise<ImageDescriptionResult>;

async function describeWithSelectedModel(
	selection: ImageDescriptionModel,
	image: ViewedImage,
	ctx: ExtensionContext,
	signal: AbortSignal | undefined,
): Promise<ImageDescriptionResult> {
	const destination = `${selection.provider}/${selection.model}`;
	const model = ctx.modelRegistry.find(selection.provider, selection.model);
	if (!isImageDescriptionModel(model))
		throw new Error(
			`Image description model ${destination} is unavailable or cannot take images. Ask the user to configure a vision model.`,
		);
	return describeImage(image, destination, signal, (input, options) =>
		ctx.modelRegistry.streamSimple(model, input, options).result(),
	);
}

export function createImageDescription(
	pi: Pick<ExtensionAPI, "getSettings">,
	config: CodexConversionConfig["tools"],
): DescribeImage | undefined {
	if (!config.viewImageFallback) return undefined;
	return async (image, ctx, signal) => {
		if (pi.getSettings().images?.blockImages)
			throw new Error("Image reading is disabled by user settings.");
		signal?.throwIfAborted();
		const model = config.imageDescriptionModel;
		if (model === null)
			throw new Error(
				"Image description model is invalid. Ask the user to configure a vision model.",
			);
		if (!model)
			throw new Error(
				"No image description model is configured. Ask the user to select a vision model.",
			);
		return describeWithSelectedModel(model, image, ctx, signal);
	};
}
