import {
	MIN_TOOL_AUDIO_WAV_SECONDS,
	UNSUPPORTED_AUDIO_INPUT_PLACEHOLDER,
	prepareInlineAudioDataUrl,
	type CodexToolAudioItem,
} from "@howaboua/pi-codex-wire/audio";
import type { RuntimeToolResult } from "./types.ts";

const TRUNCATION_NOTICE =
	"[Output truncated; later results may be missing. Narrow reads; retry discovery in its own cell. NEVER repeat side effects for output]";

type PiContent = RuntimeToolResult["content"][number];
type Output = PiContent | { type: "input_audio"; audio_url: string };

function prepareAudio(url: string, available: boolean) {
	if (!available) return UNSUPPORTED_AUDIO_INPUT_PLACEHOLDER;
	const prepared = prepareInlineAudioDataUrl(url);
	if (!prepared.ok) return prepared.placeholder;
	if (
		prepared.mimeType === "audio/wav" &&
		prepared.durationSeconds !== undefined &&
		prepared.durationSeconds < MIN_TOOL_AUDIO_WAV_SECONDS
	)
		return "Audio output omitted because the clip is shorter than 25 ms; use a longer clip.";
	return prepared;
}

// Codex charges mixed output in source order, keeping whole clips or skipping
// them without exhausting the budget for later items. Prefixes are Pi metadata.
export function budgetOutput(
	items: Output[],
	maxTokens: number,
	audioAvailable: boolean,
	prefix: PiContent[],
) {
	const content = [...prefix];
	const audioItems: CodexToolAudioItem[] = [];
	const mixed = items.some((item) => item.type === "input_audio");
	let remaining = maxTokens * 4;
	let omittedAudio = 0;
	let omittedText = 0;
	let truncated = false;
	for (const item of items) {
		if (item.type === "image") {
			content.push(item);
			continue;
		}
		let text: string;
		if (item.type === "input_audio") {
			const clip = prepareAudio(item.audio_url, audioAvailable);
			if (typeof clip !== "string") {
				if (clip.toolTokens * 4 > remaining) {
					omittedAudio++;
					continue;
				}
				remaining -= clip.toolTokens * 4;
				audioItems.push({
					type: "input_audio",
					audio_url: clip.audioUrl,
					contentIndex: content.length,
					...(clip.durationSeconds !== undefined
						? { durationSeconds: clip.durationSeconds }
						: {}),
				});
				continue;
			}
			text = clip;
		} else text = item.text;
		if (mixed && !text) continue;
		if (!remaining) {
			if (mixed) omittedText++;
			else if (!truncated)
				content.push({ type: "text", text: TRUNCATION_NOTICE });
			truncated = true;
			continue;
		}
		// Keep Pi's character-based truncation for ordinary cells. Mixed
		// text costs ceil(UTF-8 bytes / 4) per block, not across blocks.
		const cost = mixed
			? Math.ceil(Buffer.byteLength(text) / 4) * 4
			: text.length;
		if (cost > remaining) {
			text =
				(mixed ? utf8Prefix(text, remaining) : text.slice(0, remaining)) +
				"\n" +
				TRUNCATION_NOTICE;
			truncated = true;
		}
		content.push({ type: "text", text });
		remaining = Math.max(0, remaining - cost);
	}
	if (omittedText)
		content.push({
			type: "text",
			text: `[omitted ${omittedText} text items ...]`,
		});
	if (omittedAudio)
		content.push({
			type: "text",
			text: `[omitted ${omittedAudio} audio items ...]`,
		});
	return { content, audioItems };
}

function utf8Prefix(text: string, limit: number) {
	const bytes = Buffer.allocUnsafe(limit);
	return bytes.toString("utf8", 0, bytes.write(text));
}
