import type {
	ImageContent,
	TextContent,
} from "@earendil-works/pi-roam/v1/worker";
import { TRUNCATION_NOTICE } from "../shared/exec-source.ts";
import { CellMedia, visibleText } from "../shared/psychoscript-runtime.ts";
type Block = ImageContent | TextContent;
type Clip = { type: "input_audio"; audio_url: string; contentIndex: number };

export class CellOutput {
	#blocks: Block[] = [];
	#audio: Clip[] = [];
	readonly media = new CellMedia({
		text: (value) => this.text(value),
		image: ({ mimeType, data }) => {
			this.#blocks.push({ type: "image", mimeType, data });
		},
		audio: (url) => {
			this.#audio.push({
				type: "input_audio",
				audio_url: url,
				contentIndex: this.#blocks.length,
			});
			this.#blocks.push({
				type: "text",
				text: "[Audio you can’t hear on this model.]",
			});
		},
	});
	text(value: string) {
		const last = this.#blocks.at(-1);
		const text = visibleText(value);
		if (
			last?.type === "text" &&
			this.#audio.at(-1)?.contentIndex !== this.#blocks.length - 1
		) {
			last.text += "\n" + text;
		} else this.#blocks.push({ type: "text", text });
	}
	/** Status leads: Durable and the budget both keep the start of a long result. */
	take(allowAudio: boolean, maxTokens: number, status: readonly string[]) {
		// Providers may join text blocks without a separator.
		const output: Block[] = status.map((text) => ({
			type: "text",
			text: text + "\n",
		}));
		const prefix = output.length;
		const clipsByBlock = new Map(
			this.#audio.map((clip) => [clip.contentIndex, clip]),
		);
		const clips: Clip[] = [];
		const printed: string[] = [];
		let remaining = maxTokens * 4;
		let truncated = false;
		for (const [index, block] of this.#blocks.entries()) {
			const clip = clipsByBlock.get(index);
			if (clip) clips.push({ ...clip, contentIndex: output.length });
			if (clip || block.type === "image") {
				output.push(block);
				continue;
			}
			if (truncated) continue;
			let { text } = block;
			if (text.length > remaining) {
				text = text.slice(0, remaining) + "\n" + TRUNCATION_NOTICE;
				truncated = true;
			} else remaining -= text.length;
			printed.push(text);
			output.push({ type: "text", text });
		}
		this.#blocks = [];
		this.#audio = [];
		if (output.length === prefix && !prefix)
			output.push({ type: "text", text: "OK" });
		return {
			output,
			text: printed.join("\n"),
			codexAudio: allowAudio && clips.length ? clips : undefined,
		};
	}
}
