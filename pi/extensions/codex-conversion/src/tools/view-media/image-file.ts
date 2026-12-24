import { readFile } from "node:fs/promises";
import {
	convertToPng,
	detectSupportedImageMimeTypeFromFile,
	formatDimensionNote,
	resizeImage,
} from "@earendil-works/pi-coding-agent";
import { convertHeicToPng } from "../../shared/media/ffmpeg.ts";
import {
	isHeic,
	type MediaResolution,
	RESOLUTION_MAX_DIM,
} from "../../shared/media/files.ts";
import { mediaEnvironment } from "./environment.ts";
import type { ViewedImage } from "./output.ts";

/** Pi's base64 budget for one image. A cell refuses larger ones. */
const MAX_IMAGE_BYTES = 4.5 * 1024 * 1024;

/**
 * Decodes an image, shrinking it if it has to. A provider rejects a broken
 * one, and with it every later request of the conversation.
 */
export async function fitImage(
	bytes: Uint8Array,
	mimeType: string,
	maxDim = Number.POSITIVE_INFINITY,
	maxBytes = MAX_IMAGE_BYTES,
) {
	const image = await resizeImage(bytes, mimeType, {
		maxWidth: maxDim,
		maxHeight: maxDim,
		maxBytes: Math.min(maxBytes, MAX_IMAGE_BYTES),
	});
	if (!image) throw new Error("The image could not be decoded");
	return image;
}

/** Reads an image at its own size unless a resolution is given. */
export async function readImageFile(
	file: string,
	expectedType: string,
	resolution: MediaResolution | undefined,
	signal: AbortSignal | undefined,
): Promise<{ image: ViewedImage; note: string | undefined }> {
	let bytes: Uint8Array;
	let mimeType: string | null = "image/png";
	if (isHeic(expectedType))
		bytes = await convertHeicToPng(file, mediaEnvironment(signal));
	else {
		// The extension can be wrong. Only the contents count.
		mimeType = await detectSupportedImageMimeTypeFromFile(file);
		if (!mimeType)
			throw new Error(
				"This isn’t a PNG, JPEG, WebP, GIF or BMP image. Use exec_command for text files",
			);
		bytes = await readFile(file, { signal });
		if (mimeType === "image/gif" || mimeType === "image/bmp") {
			const png = await convertToPng(
				Buffer.from(bytes).toString("base64"),
				mimeType,
			);
			if (!png) throw new Error("The image could not be decoded");
			bytes = Buffer.from(png.data, "base64");
			mimeType = png.mimeType;
		}
	}
	const image = await fitImage(
		bytes,
		mimeType,
		resolution && RESOLUTION_MAX_DIM[resolution],
	);
	signal?.throwIfAborted();
	return {
		image: {
			type: "image",
			data: image.data,
			mimeType: image.mimeType,
			detail: "original",
		},
		// A smaller file at the same size needs no coordinate mapping.
		note:
			image.width === image.originalWidth
				? undefined
				: formatDimensionNote(image),
	};
}
