import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
	MIN_TOOL_AUDIO_WAV_SECONDS,
	audioMimeForPath,
	hasToolAudioHost,
	orderedToolBlocks,
	readLocalAudioDataUrl,
	toolAudioFromDetails,
	withToolAudioDetails,
	type CodexToolAudioItem,
} from "@howaboua/pi-codex-wire/audio";
import type {
	AgentToolResult,
	ExtensionAPI,
	ExtensionContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { arr, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { Text } from "@earendil-works/pi-tui";
import { supportsViewImageInputs } from "../../adapter/prompt/model-support.ts";
import {
	mediaFileName,
	mediaKind,
	type MediaResolution,
	VIEW_MEDIA_DESCRIPTION,
} from "../../shared/media/files.ts";
import { inspectRecording } from "../../shared/media/recording.ts";
import { renderCodexToolCell } from "../../ui/tool-rendering/codex-tool-cell.ts";
import { renderTextWithImages } from "../../ui/tool-rendering/media.ts";
import { MAX_AUDIO_URL_BYTES } from "../code-mode/content-output.ts";
import type { DescribeImage } from "./description.ts";
import { mediaEnvironment } from "./environment.ts";
import { fitImage, readImageFile } from "./image-file.ts";
import { describedImages, type ViewedImage } from "./output.ts";

const VIEW_MEDIA_PARAMETERS = obj(
	{
		path: str(),
		resolution: opt(
			oneOf(["low", "medium", "high", "original"], {
				description: "Default: original for images, medium for video",
			}),
		),
		start: opt(num({ description: "Seconds from start" })),
		end: opt(num({ description: "Seconds from start" })),
		fps: opt(num()),
		modalities: opt(arr(oneOf(["frames", "audio"]))),
	},
	{ open: true },
);

interface ViewMediaParams {
	path: string;
	resolution?: MediaResolution;
	start?: number;
	end?: number;
	fps?: number;
	modalities?: ("frames" | "audio")[];
}

interface ViewMediaToolOptions {
	describeForTextModels?: DescribeImage | undefined;
	/** The most characters one nested result may have. */
	nestedResultLimit?(): number | undefined;
	customRendering?: boolean | undefined;
	promptSnippet?: boolean | undefined;
}

type ViewMediaResult = AgentToolResult<unknown> & { isError?: boolean };
type Clip = Extract<CodexToolAudioItem, { audio_url: string }>;

const audioClip = (
	audioUrl: string,
	contentIndex: number,
	label: string,
	durationSeconds?: number,
): Clip => ({
	type: "input_audio",
	audio_url: audioUrl,
	contentIndex,
	label,
	...(durationSeconds === undefined ? {} : { durationSeconds }),
});

function prepareViewMediaArguments(args: unknown) {
	if (!args || typeof args !== "object") return args as { path: string };
	const given = args as Record<string, unknown>;
	const path =
		given["path"] ??
		given["file_path"] ??
		given["image_path"] ??
		given["audio_path"];
	return {
		...given,
		path: typeof path === "string" ? path.trim().replace(/^@/, "") : path,
	} as { path: string };
}

async function viewImage(
	image: { file: string; path: string; mimeType: string },
	resolution: MediaResolution | undefined,
	describe: DescribeImage | undefined,
	signal: AbortSignal | undefined,
	ctx: ExtensionContext,
): Promise<ViewMediaResult> {
	const sees = supportsViewImageInputs(ctx.model);
	if (!sees && !describe)
		throw new Error(
			"You can’t view images. Tell the user to turn on Image description fallback in /pcc or switch models",
		);
	const viewed = await readImageFile(
		image.file,
		image.mimeType,
		resolution,
		signal,
	);
	if (sees || !describe)
		return {
			content: [
				...(viewed.note ? [{ type: "text" as const, text: viewed.note }] : []),
				viewed.image,
			],
			details: { viewMedia: true },
		};
	const result = await describe(viewed.image, ctx, signal);
	if ("error" in result)
		return {
			content: [{ type: "text", text: result.error }],
			details: {},
			isError: true,
			usage: result.usage,
		};
	return {
		content: [{ type: "text", text: result.description }],
		usage: result.usage,
		details: {
			viewImageDescription: {
				image: viewed.image,
				path: image.path,
				description: result.description,
			},
		},
	};
}

/** Sends a clip as it is, without ffmpeg, when the model can take the whole file. */
async function readWholeClip(
	file: string,
	bytes: number,
	maxUrlBytes: number,
	signal: AbortSignal | undefined,
): Promise<ViewMediaResult | undefined> {
	const maxBytes =
		3 * Math.floor((maxUrlBytes - "data:audio/webm;base64,".length) / 4);
	if (!audioMimeForPath(file) || bytes > maxBytes) return undefined;
	const { audioUrl, mimeType, durationSeconds } = await readLocalAudioDataUrl(
		file,
		maxBytes,
		signal,
	);
	if (
		mimeType === "audio/wav" &&
		durationSeconds !== undefined &&
		durationSeconds < MIN_TOOL_AUDIO_WAV_SECONDS
	)
		throw new Error(
			"Audio clip is shorter than 25 ms and cannot be encoded reliably; use a longer clip",
		);
	const name = mediaFileName(file);
	const length =
		durationSeconds === undefined ? "" : `, ${durationSeconds.toFixed(1)}s`;
	return {
		content: [{ type: "text", text: `Audio ${name}: ${mimeType}${length}.` }],
		details: withToolAudioDetails({ viewMedia: true }, [
			audioClip(audioUrl, 1, name, durationSeconds),
		]),
	};
}

export function createViewMediaTool(
	pi: ExtensionAPI,
	options: ViewMediaToolOptions = {},
): ToolDefinition<typeof VIEW_MEDIA_PARAMETERS> {
	return {
		name: "view_media",
		label: "view_media",
		description: VIEW_MEDIA_DESCRIPTION,
		...(options.promptSnippet === false
			? {}
			: { promptSnippet: "Inspect local images, audio and videos" }),
		parameters: VIEW_MEDIA_PARAMETERS,
		prepareArguments: prepareViewMediaArguments,
		async execute(
			_toolCallId,
			input,
			signal,
			_onUpdate,
			ctx,
		): Promise<ViewMediaResult> {
			signal?.throwIfAborted();
			const params = input as ViewMediaParams;
			if (!params.path) throw new Error("view_media requires a path");
			const file = resolve(ctx.cwd, params.path);
			const name = mediaFileName(file);
			const info = await stat(file).catch(() => undefined);
			if (!info) throw new Error(`view_media found no file at ${file}`);
			if (!info.isFile()) throw new Error(`${file} is not a file`);
			// Anything else may still be an image with an unusual name.
			const media = mediaKind(file) ?? { kind: "image", mimeType: "" };
			if (media.kind === "image")
				return viewImage(
					{ file, path: params.path, mimeType: media.mimeType },
					params.resolution,
					options.describeForTextModels,
					signal,
					ctx,
				);

			const hearsAudio = hasToolAudioHost(pi, ctx);
			if (
				media.kind === "audio" &&
				hearsAudio &&
				params.start === undefined &&
				params.end === undefined
			) {
				// Reserve the JSON envelope around the clip.
				const limit = (options.nestedResultLimit?.() ?? Infinity) - 1024;
				const whole = await readWholeClip(
					file,
					info.size,
					Math.min(MAX_AUDIO_URL_BYTES, limit),
					signal,
				);
				if (whole) return whole;
			}
			const parts = await inspectRecording(
				{ ...params, path: file, name, bytes: info.size, kind: media.kind },
				{
					env: mediaEnvironment(signal),
					seesImages: supportsViewImageInputs(ctx.model),
					hearsAudio,
					maxImages: ctx.model?.inputLimits?.images?.maxPerRequest,
					prepareFrame: ({ bytes, mimeType }, { maxDim, maxBytes }) =>
						fitImage(bytes, mimeType, maxDim, maxBytes),
				},
			);
			signal?.throwIfAborted();
			const content: ({ type: "text"; text: string } | ViewedImage)[] = [];
			const clips: Clip[] = [];
			for (const part of parts) {
				if (part.type === "audio")
					clips.push(
						audioClip(
							`data:${part.mimeType};base64,${Buffer.from(part.bytes).toString("base64")}`,
							content.length,
							name,
						),
					);
				else if (part.type === "text") content.push(part);
				else
					content.push({
						type: "image",
						data: part.data,
						mimeType: part.mimeType,
						detail: "high",
					});
			}
			return {
				content,
				details: withToolAudioDetails({ viewMedia: true }, clips),
			};
		},
		...(options.customRendering === false
			? {}
			: {
					renderCall(args, theme) {
						const path =
							args && typeof args === "object" && "path" in args
								? args.path
								: undefined;
						return renderCodexToolCell(
							"Viewed",
							typeof path === "string" ? path : undefined,
							theme,
						);
					},
					renderResult(result, { isPartial }, theme, context) {
						if (isPartial)
							return new Text(theme.fg("warning", "Loading media..."), 0, 0);
						const text = result.content
							.flatMap((item) => (item.type === "text" ? [item.text] : []))
							.filter((line) => !/^\[(?:t=|audio )[^\]]*\]$/.test(line))
							.join("\n");
						// Pi owns result-content images. Only text-model previews live exclusively in details.
						const previews = result.content.some(
							(item) => item.type === "image",
						)
							? []
							: describedImages(result.details);
						return renderTextWithImages(
							theme.fg("dim", text),
							previews,
							theme,
							{
								showImages: context.showImages,
								lastComponent: context.lastComponent,
							},
						);
					},
				}),
	};
}

/** The blocks `content()` takes, in order, with the sound back in its place. */
export function viewedMediaBlocks(result: AgentToolResult<unknown>) {
	return orderedToolBlocks(
		result.content,
		toolAudioFromDetails(result.details),
	).flatMap((block): Record<string, unknown>[] => {
		if (block.type === "input_audio")
			return "audio_url" in block
				? [{ type: "audio", data: block.audio_url }]
				: [];
		if (block.type === "text") return [{ type: "text", text: block.text }];
		if (block.type !== "image") return [];
		const detail = "detail" in block ? block.detail : undefined;
		return [
			{
				type: "image",
				data: block.data,
				mimeType: block.mimeType,
				_meta: { "codex/imageDetail": detail ?? "high" },
			},
		];
	});
}
