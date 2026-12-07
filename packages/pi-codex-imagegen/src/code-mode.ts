import { imageContentsFromImagegenOutput } from "./output.js";

interface ResultContent {
	type: string;
	text?: string;
	data?: string;
	mimeType?: string;
	detail?: string;
}

function resultText(content: ResultContent[]): string {
	return content
		.filter(
			(item): item is ResultContent & { text: string } =>
				item.type === "text" && typeof item.text === "string",
		)
		.map((item) => item.text)
		.join("\n");
}

export function imagegenCodeModeResult(result: {
	content: ResultContent[];
	details?: unknown;
}): unknown {
	let image = result.content.find(
		(item): item is ResultContent & { data: string; mimeType: string } =>
			item.type === "image" &&
			typeof item.data === "string" &&
			typeof item.mimeType === "string",
	);
	const { details } = result;
	if (
		!image &&
		details !== null &&
		typeof details === "object" &&
		"path" in details &&
		typeof details.path === "string" &&
		"images" in details &&
		Array.isArray(details.images)
	) {
		const images = details.images.flatMap((entry: unknown) => {
			if (
				entry === null ||
				typeof entry !== "object" ||
				!("absolute_path" in entry) ||
				typeof entry.absolute_path !== "string"
			)
				return [];
			const mime = "mime_type" in entry ? entry.mime_type : undefined;
			const preview =
				"preview_absolute_path" in entry
					? entry.preview_absolute_path
					: undefined;
			if (
				(mime != null && typeof mime !== "string") ||
				(preview != null && typeof preview !== "string")
			)
				return [];
			return [
				{
					absolute_path: entry.absolute_path,
					mime_type: mime ?? undefined,
					preview_absolute_path: preview ?? undefined,
				},
			];
		});
		image = imageContentsFromImagegenOutput({ path: details.path, images })[0];
	}
	const outputHint = resultText(result.content);
	if (!image || !image.mimeType) return outputHint || "(no output)";
	return {
		image_url: "data:" + image.mimeType + ";base64," + image.data,
		detail: image.detail ?? "high",
		...(outputHint ? { output_hint: outputHint } : {}),
	};
}
