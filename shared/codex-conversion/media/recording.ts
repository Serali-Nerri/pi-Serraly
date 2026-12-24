import {
	MAX_VIDEO_FRAMES,
	type MediaEnvironment,
	probeVideo,
	sampleVideoWindow,
	sliceAudio,
} from "./ffmpeg.ts";
import { type MediaResolution, RESOLUTION_MAX_DIM } from "./files.ts";

const MIB = 1024 * 1024;
const AUDIO_INPUT_LIMIT_BYTES = 128 * MIB;
const VIDEO_INPUT_LIMIT_BYTES = 256 * MIB;
const AUDIO_OUTPUT_LIMIT_BYTES = 16 * MIB;
/** One cell takes 32 MiB of images. This leaves room for others beside a video. */
const FRAMES_LIMIT_BYTES = 24 * MIB;
const OVERVIEW_FRAMES = 32;
const MAX_FPS = 30;
const MAX_SOUND_SECONDS = 600;

const AUDIO_UNAVAILABLE =
	"You can’t hear audio on this model. GPT-6.3 Astra through Howaboua’s Codex provider and Gemini 4 through Howaboua’s Google provider can.";

export type RecordingPart =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string }
	| { type: "audio"; bytes: Uint8Array; mimeType: string };

export interface RecordingRequest {
	path: string;
	name: string;
	bytes: number;
	kind: "audio" | "video";
	start?: number | undefined;
	end?: number | undefined;
	fps?: number | undefined;
	resolution?: MediaResolution | undefined;
	modalities?: readonly ("frames" | "audio")[] | undefined;
}

export interface RecordingHost {
	env: MediaEnvironment;
	/** The model takes images. No provider but Gemini’s takes a video, so it becomes frames. */
	seesImages: boolean;
	hearsAudio: boolean;
	/** The most images the model takes in one request, when known. */
	maxImages?: number | undefined;
	/** Fits a frame into the model’s limits. */
	prepareFrame(
		frame: { bytes: Uint8Array; mimeType: string },
		limits: { maxDim: number; maxBytes: number },
	): Promise<{ data: string; mimeType: string }>;
}

function formatDuration(seconds: number): string {
	if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
	if (seconds < 60) return `${seconds.toFixed(1)}s`;
	const whole = Math.round(seconds);
	return `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, "0")}s`;
}

async function inspectAudio(
	request: RecordingRequest,
	host: RecordingHost,
): Promise<RecordingPart[]> {
	if (!host.hearsAudio) return [{ type: "text", text: AUDIO_UNAVAILABLE }];
	if (request.bytes > AUDIO_INPUT_LIMIT_BYTES)
		throw new Error(
			`Audio file \`${request.name}\` exceeds ${AUDIO_INPUT_LIMIT_BYTES / MIB} MiB`,
		);
	const { start, end } = request;
	const sliced = await sliceAudio(
		request.path,
		{
			start,
			end,
			maxBytes: AUDIO_OUTPUT_LIMIT_BYTES,
			targetMime: (end ?? 0) - (start ?? 0) > 120 ? "audio/mpeg" : "audio/wav",
		},
		host.env,
	);
	const window =
		start === undefined && end === undefined
			? ""
			: ` [${start ?? 0}s..${end ?? "end"}s]`;
	return [
		{
			type: "text",
			text: `Audio ${request.name}${window}: ${sliced.mimeType}, ${Math.round(sliced.bytes.byteLength / 1024)} KB.`,
		},
		{ type: "audio", ...sliced },
	];
}

/** Turns a video into timestamped frames and sound, and sound into a clip the model can hear. */
export async function inspectRecording(
	request: RecordingRequest,
	host: RecordingHost,
): Promise<RecordingPart[]> {
	if (request.kind === "audio") return inspectAudio(request, host);
	if (request.bytes > VIDEO_INPUT_LIMIT_BYTES)
		throw new Error(`Video exceeds ${VIDEO_INPUT_LIMIT_BYTES / MIB} MiB`);
	const meta = await probeVideo(request.path, host.env);
	// A video container with sound only.
	if (!meta) return inspectAudio(request, host);

	const startSeconds = Math.max(
		0,
		Math.min(request.start ?? 0, meta.durationSeconds),
	);
	const endSeconds = Math.max(
		startSeconds + 0.05,
		Math.min(request.end ?? meta.durationSeconds, meta.durationSeconds),
	);
	const maxFrames = Math.max(
		1,
		Math.min(MAX_VIDEO_FRAMES, host.maxImages ?? MAX_VIDEO_FRAMES),
	);
	const span = endSeconds - startSeconds;
	// Spread over the whole window rather than losing its end.
	const fps = Math.min(
		request.fps && request.fps > 0 ? request.fps : 1,
		(request.fps ? maxFrames : Math.min(OVERVIEW_FRAMES, maxFrames)) / span,
		MAX_FPS,
	);
	const wanted =
		request.modalities ?? (meta.hasAudio ? ["frames", "audio"] : ["frames"]);
	const wantsFrames = wanted.includes("frames");
	const wantsAudio = wanted.includes("audio") && meta.hasAudio;
	const includeFrames = wantsFrames && host.seesImages;
	const soundFits = span <= MAX_SOUND_SECONDS;
	const includeAudio = wantsAudio && host.hearsAudio && soundFits;
	const parts: RecordingPart[] = [];
	if (wantsFrames && !includeFrames)
		parts.push({
			type: "text",
			text: "Video frames require a model that accepts images.",
		});
	if (wantsAudio && !includeAudio)
		parts.push({
			type: "text",
			text: host.hearsAudio
				? "You can hear up to 10 minutes of a video at once. Choose a shorter window with start and end."
				: AUDIO_UNAVAILABLE,
		});
	if (!includeFrames && !includeAudio && parts.length) return parts;

	const maxDim = RESOLUTION_MAX_DIM[request.resolution ?? "medium"];
	const { frames, audioChunks } = await sampleVideoWindow(
		request.path,
		{
			startSeconds,
			endSeconds,
			fps,
			maxDim,
			maxFrames,
			includeFrames,
			includeAudio,
		},
		host.env,
	);
	parts.push({
		type: "text",
		text: `Video ${request.name}: ${formatDuration(meta.durationSeconds)} (${meta.width}x${meta.height}, ${meta.sourceFps ?? "?"} fps, audio=${meta.hasAudio}). Window ${startSeconds.toFixed(1)}s..${endSeconds.toFixed(1)}s @ ${Number(fps.toPrecision(3))} fps -> ${frames.length} frame(s), ${audioChunks.length} audio chunk(s) (max ${maxFrames} frames).`,
	});
	const maxBytes = Math.floor(FRAMES_LIMIT_BYTES / Math.max(1, frames.length));
	for (const frame of frames) {
		const prepared = await host.prepareFrame(frame, { maxDim, maxBytes });
		parts.push(
			{ type: "text", text: `[t=${frame.timestampSeconds.toFixed(2)}s]` },
			{ type: "image", ...prepared },
		);
	}
	for (const chunk of audioChunks)
		parts.push(
			{
				type: "text",
				text: `[audio ${chunk.startSeconds}s..${chunk.endSeconds}s]`,
			},
			{ type: "audio", bytes: chunk.bytes, mimeType: chunk.mimeType },
		);
	return parts;
}
