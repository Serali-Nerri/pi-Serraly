export type ViewedImage = {
	type: "image";
	data: string;
	mimeType: string;
	detail: "high" | "original";
};

/** The picture behind a description. It’s shown to the user, never to a model that can’t see it. */
export function describedImages(details: unknown): ViewedImage[] {
	if (!details || typeof details !== "object") return [];
	const description = (details as { viewImageDescription?: unknown })
		.viewImageDescription;
	if (!description || typeof description !== "object") return [];
	const image = (description as { image?: unknown }).image;
	return isViewedImage(image) ? [image] : [];
}

function isViewedImage(value: unknown): value is ViewedImage {
	return Boolean(
		value &&
		typeof value === "object" &&
		(value as { type?: unknown }).type === "image" &&
		typeof (value as { data?: unknown }).data === "string" &&
		typeof (value as { mimeType?: unknown }).mimeType === "string" &&
		((value as { detail?: unknown }).detail === "high" ||
			(value as { detail?: unknown }).detail === "original"),
	);
}
