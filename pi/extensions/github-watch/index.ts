import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { compile, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { GitHubGateway } from "./src/github.js";
import { WatchManager } from "./src/manager.js";

const parameters = obj({
	action: opt({ ...oneOf(["watch", "status", "cancel"]), type: "string" }),
	thread: opt(str()),
});
const checkParameters = compile(parameters).check;
const USAGE =
	"Actions: watch, status, cancel. thread: issue/PR or Actions run URL, owner/repo#123, or issue/PR number in this repo. Watch a PR and each relevant Actions run URL separately. Cancel without thread cancels all. Automatic updates: PR commits, others' feedback, unresolved review threads and run completion. First PR check takes seven minutes. Fetch bodies and logs separately. Stops on PR close, run completion or session exit. Temporary errors retry silently. Watch again to resume a paused watch.";

export default async function githubWatch(pi: ExtensionAPI) {
	const manager = new WatchManager(
		pi,
		new GitHubGateway(pi, process.env["GH_HOST"] || "github.com"),
	);
	pi.on("session_start", (_event, ctx) => manager.reset(ctx));
	pi.on("session_compact", (_event, ctx) => manager.scheduleFlush(ctx));
	pi.on("session_compact_failed", (_event, ctx) => manager.scheduleFlush(ctx));
	pi.on("session_tree", (_event, ctx) => manager.scheduleFlush(ctx));
	pi.on("agent_settled", (_event, ctx) => manager.scheduleFlush(ctx));
	pi.on("session_shutdown", () => manager.reset());

	const tool = defineTool({
		name: "github_watch",
		label: "GitHub watch",
		description:
			"Watch GitHub feedback, PR commits or Actions completion in this session instead of polling gh",
		parameters,
		async execute(_id, args, signal, _update, ctx) {
			if (!checkParameters(args))
				throw new Error("Invalid arguments. Call github_watch({}) for usage.");
			if (signal?.aborted) throw new Error("Watch request cancelled.");
			const result = (text: string) => ({
				content: [{ type: "text" as const, text }],
				details: {},
			});
			if (args.action === undefined) {
				if (args.thread !== undefined)
					throw new Error(
						"Specify watch or cancel with thread. Call github_watch({}) for usage.",
					);
				return result(USAGE);
			}
			if (args.action === "status") {
				manager.setContext(ctx);
				return result(manager.status());
			}
			return result(
				await manager.change(args.action, args.thread, ctx, signal),
			);
		},
	});
	pi.registerTool(tool);

	try {
		const { adaptToolForCodeMode, registerCodeModeExtensionTools } =
			await import("@thelya/pi-codex-conversion/code-mode");
		const registration = registerCodeModeExtensionTools(pi, () => [
			adaptToolForCodeMode(tool, { discovery: "empty" }),
		]);
		pi.on("session_shutdown", () => registration.unregister());
	} catch (error) {
		if (
			!(error instanceof Error) ||
			!("code" in error) ||
			(error.code !== "ERR_MODULE_NOT_FOUND" &&
				error.code !== "MODULE_NOT_FOUND") ||
			!/Cannot find (?:package|module) ['"]@thelya\/pi-codex-conversion(?:\/code-mode)?['"]/.test(
				error.message,
			)
		)
			throw error;
	}
}
