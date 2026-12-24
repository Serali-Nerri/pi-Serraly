import {
	agentTool,
	contribute,
	defineFacet,
	oneOf,
	type Context,
	obj,
	opt,
	str,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { MachineProcesses } from "@earendil-works/pi-roam/v1/worker/environments";
import { serveReader, github } from "./reader.ts";
import {
	WorkerRuntime,
	type ExecutionEnv,
} from "@earendil-works/pi-roam/v1/worker";
import {
	type HeldThing,
	answered,
	againAll,
	againWhen,
	defineTool,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	DEFAULT_TIMEOUT_SECONDS,
	GitHubWatchSettingsKind,
} from "./contract.ts";
import { githubWatchPlugin } from "./plugin.ts";
import {
	WATCH_DESCRIPTION,
	WATCH_PR_GUIDANCE,
	WATCH_USAGE,
} from "./shared/tool-copy.ts";

export default defineFacet((host, _self) => {
	let current: HeldThing<typeof GitHubWatchSettingsKind> | undefined;
	serveReader(host, (settings, ghHost) => {
		const ref =
			current?.thing === settings && current.ref.state.value.kind === "live"
				? withTicks(current.ref, "use")
				: undefined;
		if (!ref?.enabled.value || ref.ghHost.value !== ghHost) return undefined;
		return ref.repoFilter.value;
	});
	contribute(host, githubWatchPlugin.id("worker"), (object) => {
		const processes = object.registry(MachineProcesses);
		const runtime = object.registry(WorkerRuntime);

		thingHarness(object, GitHubWatchSettingsKind, (things) => {
			const nearest = things.at(-1);
			current = nearest;
			const use = nearest ? withTicks(nearest.ref, "use") : undefined;
			if (!use) return {};
			const again = againAll(
				againWhen([use.enabled], (v) => v),
				againWhen([use.repoFilter], (v) => v),
				againWhen([use.ghHost], (v) => v),
			);
			if (!use.enabled.value) return { again };

			const qualified = async (
				value: string,
				env: ExecutionEnv | undefined,
				ctx: Context,
			) => {
				const thread = value.trim();
				if (!/^#?\d+$/.test(thread)) return thread;
				if (!env) throw new Error("No conversation machine available");
				const { gateway, options } = github(
					processes.value,
					env,
					use.ghHost.value,
					DEFAULT_TIMEOUT_SECONDS,
					ctx,
				);
				const repo = await gateway.repository(options);
				return repo + "#" + thread.replace(/^#/, "");
			};
			const watchTool = defineTool({
				name: agentTool(GitHubWatchSettingsKind.name, "github-watch"),
				description: WATCH_DESCRIPTION + ". " + WATCH_PR_GUIDANCE,
				parameters: obj({
					action: opt(oneOf("watch", "status", "cancel")),
					thread: opt(str()),
				}),
				structuredOutputSchema: str(),
				replay: "unsafe",
				executionMode: "sequential",
				async execute(args, api, context) {
					const { action } = args;
					if (!action) {
						if (args.thread !== undefined)
							throw new Error(
								"Specify watch or cancel with thread. Call github_watch({}) for usage.",
							);
						return answered(
							WATCH_USAGE +
								"\nScope: current conversation. Watches survive restarts",
						);
					}
					const owner = {
						session: runtime.value.session,
						conversation: conversationKey(api.conversationId),
					};
					if (action === "status") {
						const items = await use.status(owner, context);
						return answered(
							items
								.map(
									(w) =>
										w.url +
										(w.pending ? "; delivery pending" : "") +
										(w.paused
											? "; paused: " + (w.error ?? "watch again to resume")
											: (w.retrying
													? "; " + w.error + "; retry "
													: "; watching; next check ") +
												new Date(w.nextCheckAt).toISOString().slice(0, 16) +
												"Z") +
										(w.reviewQuota
											? "; review bot usage limit" +
												(w.reviewQuotaCount && w.reviewQuotaCount > 1
													? " (" + w.reviewQuotaCount + " notices)"
													: "")
											: ""),
								)
								.join("\n") || "No active watches.",
						);
					}
					if (!args.thread?.trim()) {
						if (action === "cancel")
							return answered(await use.cancel(owner, context));
						throw new Error(
							"thread required: issue/PR or Actions run URL, owner/repo#123, or issue/PR number.",
						);
					}
					const thread = await qualified(args.thread, api.env, context);
					if (action === "cancel")
						return answered(await use.cancel({ ...owner, thread }, context));
					if (!api.env) throw new Error("No conversation machine available");
					return answered(
						await use.watch(
							{ ...owner, thread, environment: api.env.id },
							context,
						),
					);
				},
			});
			return { description: "GitHub Watch", tools: [watchTool], again };
		});
	});
});
