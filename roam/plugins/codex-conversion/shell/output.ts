import { stripVTControlCharacters } from "node:util";

// Code/Notebook return token counts only when truncated. Preserve raw interactive output.
export class ShellOutput {
	readonly #tty: boolean;
	constructor(tty: boolean) {
		this.#tty = tty;
	}
	#text = "";
	#dropped = 0;
	version = 0;
	append = (text: string, dropped = 0) => {
		this.version++;
		this.#text += text;
		this.#dropped += dropped;
		if (this.#text.length > 2 * 1024 * 1024) {
			this.#dropped += this.#text.length - 1024 * 1024;
			this.#text = this.#text.slice(-1024 * 1024);
		}
	};
	read(tokens: number, ended: boolean, consume = true) {
		const text = this.#tty
			? this.#text
			: stripVTControlCharacters(this.#text)
					.replace(/\r\n?/g, "\n")
					.replace(/[^\P{Cc}\t\n]/gu, "");
		const original = text.length + this.#dropped;
		const cap = Math.max(256, Math.floor(tokens * 4));
		let start = Math.max(0, text.length - cap);
		if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start] ?? "")) start++;
		const output = text.slice(start);
		// Deliver the full requested window once. Later empty reads can replay only a bounded final tail.
		if (consume) {
			this.#text = ended ? text.slice(-65536) : "";
			this.#dropped = ended ? original - this.#text.length : 0;
		}
		return original > output.length
			? {
					output,
					truncated: true,
					original_token_count: Math.ceil(original / 4),
				}
			: { output };
	}
}
