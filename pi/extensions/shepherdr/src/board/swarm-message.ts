import { Input } from "@earendil-works/pi-tui";
import { fit, flat } from "./swarm-frame.js";
import type { BoardRow, SwarmMember } from "./swarm-view.js";

export type SendToWorker = (worker: SwarmMember, text: string) => Promise<void>;

export function swarmMessage(send: SendToWorker, refresh: () => void) {
	let input: Input | undefined;
	let pending = false;
	let notice = "";
	return {
		get editing() {
			return !!input;
		},
		start(worker: SwarmMember) {
			if (pending || input) return;
			const name = flat(worker.name);
			notice = "To " + name + " · Enter send · Esc cancel";
			const editor = new Input({ prompt: "> " });
			input = editor;
			editor.focused = true;
			editor.onEscape = () => {
				input = undefined;
				notice = "";
			};
			editor.onSubmit = (value) => {
				const text = value.trim();
				if (!text) return;
				if (text.startsWith("/")) {
					notice = "To " + name + " · Slash commands aren’t messages.";
					return;
				}
				input = undefined;
				pending = true;
				notice = "Sending to " + name + "…";
				void send(worker, text)
					.then(() => {
						notice = "Sent to " + name;
					})
					.catch((error: unknown) => {
						notice =
							"Delivery to " + name + " unconfirmed: " + flat(String(error));
					})
					.finally(() => {
						pending = false;
						refresh();
					});
			};
		},
		handleInput(key: string) {
			if (!input && !pending) notice = "";
			if (!input) return false;
			input.handleInput(key);
			return true;
		},
		render(rows: BoardRow[], width: number) {
			if (!notice || rows.length < 2) return;
			rows[rows.length - 2] = { text: fit(notice, width) };
			if (input)
				rows[rows.length - 1] = {
					text: input.render(width)[0] ?? "",
				};
		},
	};
}
