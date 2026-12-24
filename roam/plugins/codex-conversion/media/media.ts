// Unified local media inspection (`view_media`) tool for howaboua.pcc.
// Uses WorkerRuntime.images and ffmpeg/ffprobe over ExecutionEnv.

import { Buffer } from "node:buffer";
import {
	describeImage,
	isImageDescriptionModel,
} from "../shared/image-description.ts";
import { imageLimits } from "@earendil-works/pi-roam/v1/worker";
import {
	agentTool,
	arr,
	described,
	type Context,
	unknown,
	type JsonValue,
	num,
	obj,
	oneOf,
	opt,
	str,
} from "@earendil-works/pi-roam/v1";
import type {
	ImageContent,
	TextContent,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	defineTool,
	type HarnessTool,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { PccSettingsKind } from "../contract.ts";
import { providerViewer } from "../catalog/translation.ts";
import type { ToolPresentations } from "../tool-presentation.ts";
import { convertHeicToPng } from "../shared/media/ffmpeg.ts";
import {
	isHeic,
	mediaFileName,
	mediaKind,
	RESOLUTION_MAX_DIM,
	VIEW_MEDIA_DESCRIPTION,
} from "../shared/media/files.ts";
import { inspectRecording } from "../shared/media/recording.ts";
import { mediaEnvironment } from "./environment.ts";
import { isModelInScope, type ModelScopeMode } from "../model-scope.ts";

const mediaParameters = obj({
	path: str(),
	resolution: opt(
		described(
			oneOf("low", "medium", "high", "original"),
			"Default: original for images, medium for video",
		),
	),
	start: opt(described(num(), "Seconds from start")),
	end: opt(described(num(), "Seconds from start")),
	fps: opt(num()),
	modalities: opt(arr(oneOf("frames", "audio"))),
});

const OUT_OF_SCOPE_MEDIA_MESSAGE =
	"You can’t use view_media on this model. The user can allow it under PCC model scope.";

export interface MediaToolOptions {
	readonly presentations: () => ToolPresentations;
	readonly allowAudio: (provider: string, modelId: string) => boolean;
	readonly getRuntime: () => WorkerRuntime;
	readonly getProviderType: (providerId: string) => string | undefined;
	readonly getConfig: () => {
		viewImageFallback: boolean;
		imageDescriptionModel: string;
		modelScope: ModelScopeMode;
		modelOverrides: Readonly<Record<string, boolean>>;
	};
}

type MediaPart =
	| ImageContent
	| TextContent
	| { type: "audio"; bytes: Uint8Array; mimeType: string };

function mediaResult(parts: readonly MediaPart[]) {
	const output: (ImageContent | TextContent)[] = [];
	const structuredOutput = parts.map((part): JsonValue => {
		if (part.type === "audio")
			return {
				type: "audio",
				audio_url: `data:${part.mimeType};base64,${Buffer.from(part.bytes).toString("base64")}`,
			};
		output.push(part);
		return part.type === "text"
			? { type: "text", text: part.text }
			: {
					type: "image",
					image_url: `data:${part.mimeType};base64,${part.data}`,
				};
	});
	return { output, structuredOutput };
}

/** Builds the `view_media` harness tool bound to live PCC settings and `WorkerRuntime.images`. */
export function createViewMediaTool(options: MediaToolOptions): HarnessTool {
	return defineTool({
		name: agentTool(PccSettingsKind.name, "view_media"),
		description: VIEW_MEDIA_DESCRIPTION,
		parameters: mediaParameters,
		replay: "unsafe",
		structuredOutputSchema: unknown(),
		subject: (_args, outcome) => {
			const details = outcome?.details;
			return details &&
				typeof details === "object" &&
				!Array.isArray(details) &&
				"providerTool" in details
				? details
				: {};
		},

		async execute(args, api, context: Context) {
			const config = options.getConfig();
			const agent = await api.agent(context);
			const model = agent.model
				? api.models.getModel(agent.model.provider, agent.model.modelId)
				: undefined;
			if (
				!isModelInScope(
					model
						? {
								provider: model.provider,
								providerType: options.getProviderType(model.provider),
								api: model.api,
								id: model.id,
							}
						: agent.model
							? {
									provider: agent.model.provider,
									providerType: options.getProviderType(agent.model.provider),
									id: agent.model.modelId,
								}
							: undefined,
					config.modelScope,
					config.modelOverrides,
				)
			) {
				throw new Error(OUT_OF_SCOPE_MEDIA_MESSAGE);
			}
			if (!api.env)
				throw new Error("view_media requires an execution environment");
			const viewer = providerViewer(agent, options.presentations());
			if (viewer) {
				if (Object.keys(args).some((key) => key !== "path"))
					throw new Error(
						"This model accepts only path. Trim or resize the media first.",
					);
				const result = await api.executeTool(
					viewer.name,
					{ path: args.path },
					context,
				);
				if (result.isError || typeof result.structuredOutput !== "string")
					throw new Error(
						result.diagnostics.map((d) => d.message).join("\n") ||
							"Media attachment failed",
					);
				return {
					output: [{ type: "text" as const, text: result.structuredOutput }],
					structuredOutput: result.structuredOutput,
					details: { ...result.subject, providerTool: viewer.name },
				};
			}

			const cleanPath = args.path.trim().replace(/^@/, "");
			if (!cleanPath) throw new Error("view_media requires a non-empty path");
			const name = mediaFileName(cleanPath);
			const media = mediaKind(cleanPath);
			if (!media) throw new Error("Unsupported media file " + name);
			const machine = mediaEnvironment(api.env, context);
			const destination = config.imageDescriptionModel;
			const slash = destination.indexOf("/");
			const needsDescription =
				media.kind === "image" && model && !model.input.includes("image");
			if (needsDescription && !config.viewImageFallback)
				throw new Error(
					"You can’t view images. Tell the user to turn on Image description fallback in PCC settings or switch models.",
				);
			const vision =
				needsDescription && slash > 0
					? api.models.getModel(
							destination.slice(0, slash),
							destination.slice(slash + 1),
						)
					: undefined;
			if (needsDescription && !isImageDescriptionModel(vision))
				throw new Error(
					"You can’t view images. Tell the user to choose an Image description model that supports images in PCC settings.",
				);
			const limits = imageLimits(vision ?? model);
			const prepare = async (
				bytes: Uint8Array,
				mimeType: string,
				maxDim: number,
				maxBytes = limits.maxBytes,
			) => {
				context.abortSignal?.throwIfAborted();
				const prepared = await options
					.getRuntime()
					.images.prepare(bytes, mimeType, {
						maxWidth: Math.min(maxDim, limits.maxWidth),
						maxHeight: Math.min(maxDim, limits.maxHeight),
						maxBytes: Math.min(maxBytes, limits.maxBytes),
					});
				if (!prepared)
					throw new Error(
						"Cannot decode image or fit it within this model's limits",
					);
				return prepared;
			};

			const resolved = await api.env.absolutePath(cleanPath, context);
			if (!resolved.ok) throw new Error(resolved.error.message);
			const input = resolved.value;
			const info = await api.env.fileInfo(input, context);
			if (!info.ok) throw new Error(info.error.message);
			if (media.kind === "image") {
				let sourceBytes: Uint8Array;
				let { mimeType } = media;
				if (isHeic(mimeType)) {
					sourceBytes = await convertHeicToPng(input, machine);
					mimeType = "image/png";
				} else sourceBytes = await machine.readFile(input);
				const prepared = await prepare(
					sourceBytes,
					mimeType,
					RESOLUTION_MAX_DIM[args.resolution ?? "original"],
				);
				const { data: finalData, mimeType: finalMime } = prepared;
				if (vision) {
					context.abortSignal?.throwIfAborted();
					const current = options.getConfig();
					if (
						!current.viewImageFallback ||
						current.imageDescriptionModel !== destination
					)
						throw new Error("Image description settings changed.");
					const result = await describeImage(
						{ data: finalData, mimeType: finalMime },
						destination,
						context.abortSignal,
						(input, settings) =>
							api.models.completeSimple(vision, input, settings),
					);
					if ("error" in result)
						return {
							isError: true,
							output: [{ type: "text" as const, text: result.error }],
							usage: result.usage,
						};
					return {
						...mediaResult([{ type: "text", text: result.description }]),
						details: { destination },
						usage: result.usage,
					};
				}
				const note = prepared.resized
					? `Image ${name} (${prepared.resized.from.width}x${prepared.resized.from.height} -> ${prepared.resized.to.width}x${prepared.resized.to.height}, ${finalMime}).`
					: `Image ${name} (${finalMime}, ${Math.round(sourceBytes.byteLength / 1024)} KB).`;
				return mediaResult([
					{ type: "text" as const, text: note },
					{ type: "image" as const, data: finalData, mimeType: finalMime },
				]);
			}

			return mediaResult(
				await inspectRecording(
					{
						...args,
						path: input,
						name,
						bytes: info.value.size,
						kind: media.kind,
					},
					{
						env: machine,
						seesImages: !!model?.input.includes("image"),
						hearsAudio:
							!!agent.model &&
							options.allowAudio(
								agent.model.provider,
								model?.id ?? agent.model.modelId,
							),
						maxImages: model?.inputLimits?.images?.maxPerRequest,
						async prepareFrame({ bytes, mimeType }, { maxDim, maxBytes }) {
							const frame = await prepare(bytes, mimeType, maxDim, maxBytes);
							return { data: frame.data, mimeType: frame.mimeType };
						},
					},
				),
			);
		},
	});
}
