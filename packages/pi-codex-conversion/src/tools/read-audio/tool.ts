import { basename, resolve } from "node:path";
import {
	MIN_TOOL_AUDIO_WAV_SECONDS,
	readLocalAudioDataUrl,
	hasToolAudioHost,
	withToolAudioDetails,
} from "@howaboua/pi-codex-wire/audio";
import type {
	AgentToolResult,
	ExtensionAPI,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { obj, str } from "@earendil-works/pi-schema";
import { Text } from "@earendil-works/pi-tui";
import { renderCodexToolCell } from "../../ui/tool-rendering/codex-tool-cell.ts";
import { MAX_AUDIO_URL_BYTES } from "../code-mode/content-output.ts";

const READ_AUDIO_UNSUPPORTED_MESSAGE =
	"read_audio requires a model and provider that accept audio tool results";

interface ReadAudioParams {
	path: string;
}

interface CreateReadAudioToolOptions {
	nestedResultLimit?(): number | undefined;
	customRendering?: boolean | undefined;
	promptSnippet?: boolean | undefined;
}

type ReadAudioParameters = ReturnType<typeof createReadAudioParameters>;

function createReadAudioParameters() {
	return obj({ path: str() }, { open: true });
}

function parseReadAudioParams(params: unknown): ReadAudioParams {
	if (
		!params ||
		typeof params !== "object" ||
		!("path" in params) ||
		typeof params.path !== "string" ||
		!params.path.trim()
	) {
		throw new Error("read_audio requires a non-empty string 'path' parameter");
	}
	const raw = params.path.trim();
	return {
		path: raw.startsWith("@") ? raw.slice(1) : raw,
	};
}

function prepareReadAudioArguments(args: unknown): Record<string, unknown> {
	if (!args || typeof args !== "object") {
		return args as Record<string, unknown>;
	}
	const record = args as Record<string, unknown>;
	const prepared: Record<string, unknown> = { ...record };
	if (!("path" in prepared)) {
		if ("file_path" in prepared) {
			prepared["path"] = prepared["file_path"]!;
		} else if ("audio_path" in prepared) {
			prepared["path"] = prepared["audio_path"]!;
		}
	}
	return prepared;
}

function formatDuration(seconds: number | undefined): string | undefined {
	if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0)
		return undefined;
	if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
	if (seconds < 60) return `${seconds.toFixed(1)}s`;
	const mins = Math.floor(Math.round(seconds) / 60);
	const rem = Math.round(seconds) % 60;
	return `${mins}m${String(rem).padStart(2, "0")}s`;
}

export function createReadAudioTool(
	pi: ExtensionAPI,
	options: CreateReadAudioToolOptions = {},
): ToolDefinition<ReadAudioParameters> {
	const parameters = createReadAudioParameters();

	return {
		name: "read_audio",
		label: "read_audio",
		description: "Read audio file (wav, mp3, m4a, webm, ogg)",
		...(options.promptSnippet === false
			? {}
			: { promptSnippet: "Read audio file" }),
		parameters,
		prepareArguments: prepareReadAudioArguments,
		async execute(
			toolCallId,
			params,
			signal,
			_onUpdate,
			ctx,
		): Promise<AgentToolResult<unknown>> {
			signal?.throwIfAborted();
			if (!hasToolAudioHost(pi, ctx)) {
				throw new Error(READ_AUDIO_UNSUPPORTED_MESSAGE);
			}
			const typedParams = parseReadAudioParams(params);
			const resolvedPath = resolve(ctx.cwd, typedParams.path);
			// Pi assigns <parent id>/<n> to ctx.executeTool calls. Direct
			// reads don't cross a worker/host frame and keep the full file limit.
			const nested = /\/\d+$/.test(toolCallId);
			// Reserve the JSON envelope, longest MIME prefix and complete base64 groups.
			const limit = options.nestedResultLimit?.();
			const urlBytes =
				limit === undefined
					? MAX_AUDIO_URL_BYTES
					: Math.min(MAX_AUDIO_URL_BYTES, limit - 128);
			const nestedBytes =
				3 * Math.floor((urlBytes - "data:audio/webm;base64,".length) / 4);
			const loaded = await readLocalAudioDataUrl(
				resolvedPath,
				nested ? nestedBytes : undefined,
			);
			signal?.throwIfAborted();
			if (
				loaded.mimeType === "audio/wav" &&
				loaded.durationSeconds !== undefined &&
				loaded.durationSeconds < MIN_TOOL_AUDIO_WAV_SECONDS
			) {
				throw new Error(
					"Audio clip is shorter than 25 ms and cannot be encoded reliably; use a longer clip",
				);
			}
			const duration = formatDuration(loaded.durationSeconds);
			const name = basename(resolvedPath);
			const summary = duration
				? `Audio: ${name} (${loaded.mimeType}, ${duration})`
				: `Audio: ${name} (${loaded.mimeType})`;
			return {
				content: [{ type: "text", text: summary }],
				details: withToolAudioDetails(
					{
						readAudio: true,
						path: typedParams.path,
						mimeType: loaded.mimeType,
						bytes: loaded.bytes,
						...(loaded.durationSeconds !== undefined
							? { durationSeconds: loaded.durationSeconds }
							: {}),
					},
					[
						{
							type: "input_audio",
							audio_url: loaded.audioUrl,
							contentIndex: 1,
							...(loaded.durationSeconds !== undefined
								? { durationSeconds: loaded.durationSeconds }
								: {}),
							label: name,
						},
					],
				),
			};
		},
		...(options.customRendering === false
			? {}
			: {
					renderCall(args, theme) {
						const path =
							args &&
							typeof args === "object" &&
							"path" in args &&
							typeof args.path === "string"
								? args.path
								: undefined;
						return renderCodexToolCell("Read Audio", path, theme);
					},
					renderResult(result, { isPartial }, theme) {
						if (isPartial) {
							return new Text(theme.fg("warning", "Loading audio..."), 0, 0);
						}
						const text = result.content
							.filter((part) => part.type === "text")
							.map((part) => part.text)
							.join("\n");
						return new Text(theme.fg("dim", text || "Audio attached"), 0, 0);
					},
				}),
	};
}
