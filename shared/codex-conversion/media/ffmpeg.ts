/** Where ffmpeg runs and its files live. Each host brings its own, bound to the call’s signal. */
export interface MediaEnvironment {
	/** Undefined: the program isn’t installed there. */
	run(
		argv: [string, ...string[]],
	): Promise<{ exitCode: number; stdout: string; stderr: string } | undefined>;
	/** Runs `use` with an empty folder and removes it afterwards, also after an abort. */
	withTempDir<T>(use: (dir: string) => Promise<T>): Promise<T>;
	join(...parts: string[]): Promise<string>;
	listDir(path: string): Promise<string[]>;
	readFile(path: string): Promise<Uint8Array>;
}

const FFMPEG_MISSING =
	"ffmpeg isn’t installed on this machine. Videos, HEIC photos and most audio need it. Tell the user, and ask whether you may install it.";

export type VideoMetadata = {
	durationSeconds: number;
	width: number;
	height: number;
	sourceFps: number | null;
	hasAudio: boolean;
};

type SampledFrame = {
	timestampSeconds: number;
	bytes: Uint8Array;
	mimeType: "image/jpeg";
};

type SampledAudioChunk = {
	startSeconds: number;
	endSeconds: number;
	bytes: Uint8Array;
	mimeType: "audio/wav" | "audio/mpeg";
};

export type SampledVideoWindow = {
	frames: SampledFrame[];
	audioChunks: SampledAudioChunk[];
};

export const MAX_VIDEO_FRAMES = 96;
/** From here on, seeking to each frame beats decoding everything between them. */
const SEEK_INTERVAL_SECONDS = 2;
const PARALLEL_SEEKS = 4;
const AUDIO_CHUNK_SECONDS = 10;

async function runBinary(
	env: MediaEnvironment,
	binary: "ffmpeg" | "ffprobe",
	args: string[],
) {
	const result = await env.run([binary, ...args]);
	if (!result) throw new Error(FFMPEG_MISSING);
	if (result.exitCode !== 0)
		throw new Error(
			binary + " failed: " + (result.stderr.slice(0, 400) || result.exitCode),
		);
	return result.stdout;
}

function parseFrameRate(raw: unknown): number | null {
	if (typeof raw !== "string" || !raw.trim()) return null;
	const parts = raw.split("/");
	const numerator = Number(parts[0]);
	const denominator = parts.length === 2 ? Number(parts[1]) : 1;
	if (
		!Number.isFinite(numerator) ||
		!Number.isFinite(denominator) ||
		denominator <= 0 ||
		numerator <= 0
	) {
		return null;
	}
	return Math.round((numerator / denominator) * 1000) / 1000;
}

/** Probe a video file's duration, dimensions, frame rate, and audio stream presence via ffprobe. */
export async function probeVideo(
	input: string,
	env: MediaEnvironment,
): Promise<VideoMetadata | undefined> {
	const stdout = await runBinary(env, "ffprobe", [
		"-v",
		"error",
		"-print_format",
		"json",
		"-show_format",
		"-show_streams",
		"-protocol_whitelist",
		"file",
		input,
	]);
	const parsed = JSON.parse(stdout) as {
		format?: { duration?: string | number };
		streams?: Array<{
			codec_type?: string;
			width?: number;
			height?: number;
			avg_frame_rate?: string;
			r_frame_rate?: string;
			duration?: string | number;
		}>;
	};
	const streams = parsed.streams ?? [];
	const videoStream = streams.find((s) => s.codec_type === "video");
	if (!videoStream && streams.some((s) => s.codec_type === "audio"))
		return undefined;
	if (!videoStream) {
		throw new Error("Input file does not contain a video stream");
	}
	const hasAudio = streams.some((s) => s.codec_type === "audio");
	const formatDuration = Number(parsed.format?.duration);
	const streamDuration = Number(videoStream.duration);
	const durationSeconds =
		Number.isFinite(formatDuration) && formatDuration > 0
			? formatDuration
			: Number.isFinite(streamDuration) && streamDuration > 0
				? streamDuration
				: 0;
	if (durationSeconds <= 0) {
		throw new Error("Could not determine video duration");
	}
	const width =
		typeof videoStream.width === "number" && videoStream.width > 0
			? videoStream.width
			: 0;
	const height =
		typeof videoStream.height === "number" && videoStream.height > 0
			? videoStream.height
			: 0;
	const sourceFps =
		parseFrameRate(videoStream.avg_frame_rate) ??
		parseFrameRate(videoStream.r_frame_rate);
	return { durationSeconds, width, height, sourceFps, hasAudio };
}

/** Extract bounded timestamped JPEG frames and optional 10-second audio chunks from a video window. */
export async function sampleVideoWindow(
	input: string,
	params: {
		startSeconds: number;
		endSeconds: number;
		fps: number;
		maxDim: number;
		maxFrames: number;
		includeFrames: boolean;
		includeAudio: boolean;
	},
	env: MediaEnvironment,
): Promise<SampledVideoWindow> {
	const { startSeconds, endSeconds, fps, maxDim, includeFrames, includeAudio } =
		params;
	const windowDuration = Math.max(0.05, endSeconds - startSeconds);

	return env.withTempDir(async (dir) => {
		const frames: SampledFrame[] = [];
		const audioChunks: SampledAudioChunk[] = [];

		if (includeFrames) {
			const interval = 1 / fps;
			const scale = `scale='min(${maxDim},iw)':'min(${maxDim},ih)':force_original_aspect_ratio=decrease:out_range=pc,format=yuvj420p`;
			const extract = async (
				from: number,
				to: number,
				filter: string,
				count: number,
				output: string,
			) =>
				runBinary(env, "ffmpeg", [
					"-hide_banner",
					"-loglevel",
					"error",
					"-ss",
					from.toFixed(3),
					"-to",
					to.toFixed(3),
					"-protocol_whitelist",
					"file",
					"-i",
					input,
					"-an",
					"-vf",
					filter,
					"-frames:v",
					String(count),
					"-q:v",
					"2",
					"-y",
					await env.join(dir, output),
				]);
			const times = Array.from(
				{
					length: Math.min(
						params.maxFrames,
						Math.max(1, Math.ceil(windowDuration * fps - 1e-6)),
					),
				},
				(_, index) => startSeconds + index * interval,
			);
			const fileName = (index: number) =>
				`frame-${String(index + 1).padStart(4, "0")}.jpg`;
			if (interval < SEEK_INTERVAL_SECONDS)
				await extract(
					startSeconds,
					endSeconds,
					`fps=${fps}:round=up,${scale}`,
					times.length,
					"frame-%04d.jpg",
				);
			else {
				const pending = [...times.entries()];
				await Promise.all(
					Array.from({ length: PARALLEL_SEEKS }, async () => {
						for (let next = pending.shift(); next; next = pending.shift())
							await extract(next[1], endSeconds, scale, 1, fileName(next[0]));
					}),
				);
			}
			// The last seek can land behind the last frame and write nothing.
			const written = new Set(await env.listDir(dir));
			for (const [index, time] of times.entries()) {
				const name = fileName(index);
				if (written.has(name))
					frames.push({
						timestampSeconds: Math.round(time * 1000) / 1000,
						bytes: await env.readFile(await env.join(dir, name)),
						mimeType: "image/jpeg",
					});
			}
		}

		if (includeAudio) {
			const useMp3 = windowDuration > 120;
			const targetExt = useMp3 ? ".mp3" : ".wav";
			const mimeType: "audio/wav" | "audio/mpeg" = useMp3
				? "audio/mpeg"
				: "audio/wav";
			const codecArgs = useMp3
				? ["-ac", "1", "-ar", "16000", "-b:a", "48k", "-f", "mp3"]
				: ["-ac", "1", "-ar", "16000", "-f", "wav"];
			let chunkIndex = 0;
			for (
				let cursor = startSeconds;
				cursor < endSeconds - 0.025;
				cursor += AUDIO_CHUNK_SECONDS
			) {
				const chunkEnd = Math.min(endSeconds, cursor + AUDIO_CHUNK_SECONDS);
				const out = await env.join(dir, `audio-${chunkIndex}${targetExt}`);
				chunkIndex++;
				await runBinary(env, "ffmpeg", [
					"-hide_banner",
					"-loglevel",
					"error",
					"-ss",
					cursor.toFixed(3),
					"-to",
					chunkEnd.toFixed(3),
					"-protocol_whitelist",
					"file",
					"-i",
					input,
					"-vn",
					...codecArgs,
					"-y",
					out,
				]);
				const data = await env.readFile(out);
				if (data.byteLength > 0) {
					audioChunks.push({
						startSeconds: Math.round(cursor * 1000) / 1000,
						endSeconds: Math.round(chunkEnd * 1000) / 1000,
						bytes: data,
						mimeType,
					});
				}
			}
		}

		return { frames, audioChunks };
	});
}

/** Slice or transcode an audio file to a supported MIME type and optional time window. */
export async function sliceAudio(
	input: string,
	params: {
		start?: number | undefined;
		end?: number | undefined;
		maxBytes: number;
		targetMime: "audio/wav" | "audio/mpeg";
	},
	env: MediaEnvironment,
): Promise<{ bytes: Uint8Array; mimeType: "audio/wav" | "audio/mpeg" }> {
	const outExt = params.targetMime === "audio/mpeg" ? ".mp3" : ".wav";
	const codecArgs =
		params.targetMime === "audio/mpeg"
			? ["-ac", "1", "-ar", "16000", "-b:a", "48k", "-f", "mp3"]
			: ["-ac", "1", "-ar", "16000", "-f", "wav"];
	return env.withTempDir(async (dir) => {
		const output = await env.join(dir, `output${outExt}`);
		const args = ["-hide_banner", "-loglevel", "error"];
		if (params.start !== undefined) args.push("-ss", params.start.toFixed(3));
		if (params.end !== undefined) args.push("-to", params.end.toFixed(3));
		args.push(
			"-protocol_whitelist",
			"file",
			"-i",
			input,
			"-vn",
			...codecArgs,
			"-fs",
			String(params.maxBytes + 1),
			"-y",
			output,
		);
		await runBinary(env, "ffmpeg", args);
		const encoded = await env.readFile(output);
		if (encoded.byteLength === 0) {
			throw new Error("Audio slice produced an empty file");
		}
		if (encoded.byteLength > params.maxBytes) {
			throw new Error(
				`Audio exceeds ${Math.floor(params.maxBytes / (1024 * 1024))} MiB after slicing; pass a shorter start/end window`,
			);
		}
		return { bytes: encoded, mimeType: params.targetMime };
	});
}

/** Convert a HEIC/HEIF image to PNG via ffmpeg on the machine. */
export async function convertHeicToPng(
	input: string,
	env: MediaEnvironment,
): Promise<Uint8Array> {
	return env.withTempDir(async (dir) => {
		const output = await env.join(dir, "output.png");
		await runBinary(env, "ffmpeg", [
			"-hide_banner",
			"-loglevel",
			"error",
			"-protocol_whitelist",
			"file",
			"-i",
			input,
			"-frames:v",
			"1",
			"-y",
			output,
		]);
		return await env.readFile(output);
	});
}
