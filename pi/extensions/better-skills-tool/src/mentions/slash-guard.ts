import type {
	InputEvent,
	InputEventResult,
	MessageEndEvent,
	MessageEndEventResult,
} from "@earendil-works/pi-coding-agent";

export function createSkillCommandGuard() {
	const pending: string[] = [];

	function guardInput(event: InputEvent): InputEventResult | undefined {
		if (!event.text.startsWith("/skill:")) return;
		pending.push(event.text);
		return { action: "transform", text: `\n${event.text}` };
	}

	function restoreUserMessage({
		message,
	}: MessageEndEvent): MessageEndEventResult | undefined {
		if (message.role !== "user" || !pending.length) return;
		const { content } = message;
		const firstText =
			typeof content === "string"
				? undefined
				: content.find((part) => part.type === "text");
		const text = typeof content === "string" ? content : firstText?.text;
		if (!text?.startsWith("\n/skill:")) return;
		const restored = text.slice(1);

		let match = -1;
		let matchLength = 0;
		for (const [index, original] of pending.entries()) {
			if (original.length <= matchLength || !restored.startsWith(original))
				continue;
			match = index;
			matchLength = original.length;
			if (original === restored) break;
		}
		if (match === -1) return;
		pending.splice(match, 1);
		return {
			message: {
				...message,
				content:
					typeof content === "string"
						? restored
						: content.map((part) =>
								part === firstText ? { ...part, text: restored } : part,
							),
			},
		};
	}

	function reset(): void {
		pending.length = 0;
	}

	return { guardInput, restoreUserMessage, reset };
}
