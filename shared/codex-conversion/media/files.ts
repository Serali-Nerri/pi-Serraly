const IMAGE_TYPES = new Map([
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".webp", "image/webp"],
	[".gif", "image/gif"],
	[".heic", "image/heic"],
	[".heif", "image/heif"],
]);
const AUDIO_EXTENSIONS = new Set([
	".wav",
	".mp3",
	".m4a",
	".aac",
	".ogg",
	".flac",
	".aiff",
]);
const VIDEO_EXTENSIONS = new Set([
	".mp4",
	".mov",
	".webm",
	".mpeg",
	".mpg",
	".mkv",
	".avi",
	".m4v",
]);

export type MediaResolution = "low" | "medium" | "high" | "original";
export const RESOLUTION_MAX_DIM: Record<MediaResolution, number> = {
	low: 384,
	medium: 640,
	high: 1024,
	original: 1920,
};

export const VIEW_MEDIA_DESCRIPTION =
	"Inspect local images, audio and videos. Video: get overview first, then narrow with start, end, fps and resolution";

export function mediaFileName(path: string): string {
	return path.slice(
		Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
	);
}

export type MediaKind =
	| { kind: "image"; mimeType: string }
	| { kind: "audio" }
	| { kind: "video" };

/** What a file is by its extension. Undefined: nothing we open. */
export function mediaKind(path: string): MediaKind | undefined {
	const name = mediaFileName(path);
	const dot = name.lastIndexOf(".");
	const extension = dot <= 0 ? "" : name.slice(dot).toLowerCase();
	const mimeType = IMAGE_TYPES.get(extension);
	if (mimeType) return { kind: "image", mimeType };
	if (AUDIO_EXTENSIONS.has(extension)) return { kind: "audio" };
	if (VIDEO_EXTENSIONS.has(extension)) return { kind: "video" };
	return undefined;
}

export const isHeic = (mimeType: string) =>
	mimeType === "image/heic" || mimeType === "image/heif";
