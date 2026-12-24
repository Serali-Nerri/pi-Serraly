import type { Host } from "psychoscript";

// Keep encoded audio below the official host's 64 MiB frame boundary.
export const MAX_AUDIO_URL_BYTES = 62 * 1024 * 1024;
const MAX_IMAGE_DATA_BYTES = 4.5 * 1024 * 1024;
export const MAX_CELL_IMAGE_BYTES = 32 * 1024 * 1024;
export const MAX_MEDIA_BLOCKS = 128;

export const cellRuntimeOptions = {
	globalObject: { name: "globalThis" },
	translate: {
		functions: "drop",
		promises: "await",
		arrayBuffers: "preserve",
	},
	limits: { maxValueDepth: 64 },
} as const;

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Printing a tool result is not a request to attach its media.
export function visibleText(value: string) {
	if (value.length < 20 || !/data:(?:image|audio)\//i.test(value)) return value;
	return value.replace(
		/data:(image|audio)\/[a-z0-9.+-]+;base64,[a-z0-9+/]+=*/gi,
		"[$1 data omitted; emit media separately]",
	);
}

function mediaData(value: unknown, key: string) {
	return (
		key === "data" &&
		record(value) &&
		(value["type"] === "image" || value["type"] === "audio")
	);
}

export function visibleJson(value: unknown) {
	return JSON.stringify(value, function (this: unknown, key, item: unknown) {
		return mediaData(this, key) ? "[media omitted]" : item;
	});
}

// Mirror the depth and list bounds of the hosts' util.inspect calls.
export function printable(value: unknown, depth = 4): unknown {
	if (depth < 0) return value;
	if (Array.isArray(value))
		return value.map((v, i) => (i < 50 ? printable(v, depth - 1) : v));
	if (value instanceof Set)
		return new Set(Array.from(value, (item) => printable(item, depth - 1)));
	if (value instanceof Map)
		return new Map(
			Array.from(value, ([key, item]) => [
				printable(key, depth - 1),
				printable(item, depth - 1),
			]),
		);
	if (!record(value) || Object.getPrototypeOf(value) !== Object.prototype)
		return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [
			key,
			mediaData(value, key) ? "[media omitted]" : printable(item, depth - 1),
		]),
	);
}

function mediaUrl(value: unknown, kind: "audio" | "image") {
	if (typeof value === "string") return value;
	if (!record(value)) return "";
	const url = value[kind + "_url"];
	if (typeof url === "string") return url;
	if (value["type"] !== kind || typeof value["data"] !== "string") return "";
	if (/^data:/i.test(value["data"])) return value["data"];
	const mime =
		value["mimeType"] ?? value["mime_type"] ?? "application/octet-stream";
	return typeof mime === "string"
		? "data:" + mime + ";base64," + value["data"]
		: "";
}

type ImageDetail = "auto" | "low" | "high" | "original";
function imageDetail(value: unknown, explicit: unknown): ImageDetail {
	const item = record(value) ? value : {};
	const meta = record(item["_meta"]) ? item["_meta"] : {};
	const detail =
		explicit ?? item["detail"] ?? meta["codex/imageDetail"] ?? "high";
	if (
		detail !== "auto" &&
		detail !== "low" &&
		detail !== "high" &&
		detail !== "original"
	)
		throw new TypeError(
			'image detail must be "auto", "low", "high", or "original"',
		);
	return detail;
}

interface RoamMediaSink {
	host?: "roam";
	text(value: string): void;
	image(block: {
		url: string;
		mimeType: string;
		data: string;
		detail: ImageDetail;
	}): void;
	audio(url: string): void;
}

// Pi's RuntimeCell budgets images together with text. Its audio helper owns
// the separate encoded budget and emits a warning rather than failing a cell.
interface PiMediaSink {
	host: "pi";
	text(value: string): void;
	image(block: { url: string; detail: ImageDetail }): void;
	audio(value: unknown): void;
}

type MediaSink = RoamMediaSink | PiMediaSink;

function iterable(value: unknown): value is Iterable<unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		Symbol.iterator in value &&
		typeof value[Symbol.iterator] === "function"
	);
}

// Budgets belong to the cell, not an exec/wait observation.
export class CellMedia {
	readonly #sink: MediaSink;
	#images = MAX_CELL_IMAGE_BYTES;
	#audio = MAX_AUDIO_URL_BYTES;
	#remaining = MAX_MEDIA_BLOCKS;
	constructor(sink: MediaSink) {
		this.#sink = sink;
	}
	#reserve() {
		if (!this.#remaining)
			throw new RangeError("A cell can emit at most 128 media blocks");
		this.#remaining--;
	}
	image(value: unknown, detail?: unknown) {
		const level = imageDetail(value, detail);
		const url = mediaUrl(value, "image");
		if (this.#sink.host === "pi") {
			if (!/^data:[a-z0-9.+-]+[/][a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test(url))
				throw new TypeError(
					"image expects a base64 data URI, {image_url}, or an image block with data and mimeType",
				);
			return this.#sink.image({ url, detail: level });
		}
		if (!/^data:/i.test(url))
			throw new TypeError("image expects a base64 image data URI");
		const length = url.length - url.indexOf(",") - 1;
		if (length > MAX_IMAGE_DATA_BYTES || length > this.#images)
			throw new RangeError(
				"Cell image limit reached; use a smaller image or video window",
			);
		const match =
			/^data:(image\/(?:png|jpeg|gif|webp));base64,([a-z0-9+/]+={0,2})$/i.exec(
				url,
			);
		if (!match || length % 4 !== 0)
			throw new TypeError(
				"image expects a base64 image data URI, {image_url}, or an image block with data and mimeType",
			);
		this.#reserve();
		this.#images -= length;
		this.#sink.image({
			url,
			mimeType: match[1]!.toLowerCase(),
			data: match[2]!,
			detail: level,
		});
	}
	audio(value: unknown) {
		if (this.#sink.host === "pi") return this.#sink.audio(value);
		const url = mediaUrl(value, "audio");
		if (!/^data:/i.test(url))
			throw new TypeError("audio expects a base64 audio data URI");
		if (url.length > this.#audio)
			throw new RangeError("Cell audio limit reached; use a shorter clip");
		if (
			(url.length - url.indexOf(",") - 1) % 4 !== 0 ||
			!/^data:audio\/(?:wav|x-wav|wave|vnd\.wave|mpeg|mp3|mp4|m4a|x-m4a|webm|ogg|pcm);base64,[a-z0-9+/]+={0,2}$/i.test(
				url,
			)
		)
			throw new TypeError(
				"audio expects a base64 audio data URI, {audio_url}, or an audio block with data and mimeType",
			);
		this.#reserve();
		this.#audio -= url.length;
		this.#sink.audio(url);
	}
	content(value: unknown) {
		if (typeof value === "string") return this.#sink.text(value);
		const blocks = iterable(value) ? value : [value];
		for (const block of blocks) {
			if (record(block)) {
				if (block["type"] === "text" && typeof block["text"] === "string") {
					if (
						record(block["_meta"]) &&
						block["_meta"]["codex/encryptedContent"] === true
					)
						throw new TypeError(
							"Encrypted text cannot be displayed; request plain text instead",
						);
					this.#sink.text(block["text"]);
					continue;
				}
				if (block["type"] === "image") {
					this.image(block);
					continue;
				}
				if (block["type"] === "audio") {
					this.audio(block);
					continue;
				}
				if (block["type"] === "resource" || block["type"] === "resource_link") {
					this.#sink.text(visibleJson(block));
					continue;
				}
			}
			throw new TypeError(
				"content expects a string, a typed content block or an array of blocks",
			);
		}
	}
	generatedImage(value: unknown, detail?: unknown) {
		const hint = record(value) ? value["output_hint"] : undefined;
		if (hint !== undefined && typeof hint !== "string")
			throw new TypeError(
				"generatedImage expects an optional string output_hint",
			);
		this.image(value, detail);
		if (hint !== undefined) this.#sink.text(hint);
	}
}

// Inject the installed runtime: Psychoscript is optional in Pi. Resolve the
// calling cell on each invocation, including globals captured by earlier cells.
export function outputGlobals(
	host: typeof Host,
	current: (key: string) => CellMedia | undefined,
) {
	function bind(method: "image" | "audio" | "content" | "generatedImage") {
		return host.fn(([value, detail], call) => {
			const media = current(call.key);
			try {
				media?.[method](value, detail);
			} catch (error) {
				if (error instanceof TypeError || error instanceof RangeError)
					throw host.fail(error.name, error.message);
				throw error;
			}
		});
	}
	return {
		image: bind("image"),
		audio: bind("audio"),
		content: bind("content"),
		generatedImage: bind("generatedImage"),
	};
}
