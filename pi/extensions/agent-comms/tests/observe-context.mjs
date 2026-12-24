import { writeFileSync } from "node:fs";
import { registerCodexContextBriefing } from "@howaboua/pi-codex-wire/developer-context";

export default function observe(pi) {
	registerCodexContextBriefing(pi, async (_ctx, _windowId, messages) => {
		writeFileSync("briefing.json", JSON.stringify(messages));
	});
	pi.on("context_with_system", ({ messages }, ctx) => {
		writeFileSync("context.json", JSON.stringify(messages));
		// Observe the final Pi context without sending a request.
		ctx.abort();
	});
}
