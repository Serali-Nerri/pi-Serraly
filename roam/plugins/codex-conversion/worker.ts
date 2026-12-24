// Worker facet of howaboua.pcc: registers `apply_patch`, `view_media`, Code Mode/Notebook execution,
// cache-safe auto reasoning (`change_reasoning` + `onRunEnd`), static Codex runtime guidelines adapted to the
// active settings, model scope filtering, and an append-only chronological time reminder hook.
// Keeps `howaboua.nested-agents-md` separate.

import {
	agentKind,
	agentTool,
	type Context,
	contribute,
	defineFacet,
	described,
	keyedEntries,
	type JsonValue,
	obj,
	oneOf,
	str,
	unknown,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import {
	conversationId,
	conversationKey,
} from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
	type Agent,
	admitBySessionAccess,
	wrapSection,
	CompactionEntry,
	type Conversation,
	defineExtension,
	GenerationTask,
	hook,
	section,
	WorkerRuntime,
	WorkerBusy,
} from "@earendil-works/pi-roam/v1/worker";
import {
	againAll,
	againWhen,
	defineTool,
	type HarnessPart,
	HarnessPlugins,
	type HarnessTool,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	AUTO_REASONING_GUIDANCE,
	PATCH_DESCRIPTION,
	PATCH_SYNTAX,
} from "./shared/tool-copy.ts";
import { recoverExecCalls, replayableExecCalls } from "./shared/exec-call.ts";
import { cellGuidelines } from "./shared/execution-copy.ts";
import { PccPersistent } from "./shared/roam-persistent/contract.ts";
import { createPersistent } from "./shared/roam-persistent/worker.ts";
import {
	AUTO_REASONING_TARGET_LEVELS,
	createAutoReasoningController,
} from "./auto-reasoning.ts";
import {
	PccSettingsKind,
	TimeReminderEntry,
	ToolCatalogue,
	type ToolExposure,
} from "./contract.ts";
import { patchEnvironment } from "./patch-environment.ts";
import { executePatch } from "./shared/patch/executor.ts";
import { describeFailure } from "./shared/patch/failure-diagnostics.ts";
import { createViewMediaTool } from "./media/media.ts";
import {
	isAutoReasoningSupported,
	isModelInScope,
	type ModelScopeMode,
} from "./model-scope.ts";
import {
	ExecutePatchError,
	type PatchOutcome,
} from "./shared/patch/patch-outcome.ts";
import { persistent } from "./persistent.ts";
import { pccPlugin } from "./plugin.ts";
import { PccShellChecks, type ShellCheck } from "./shell-check.ts";
import {
	PccToolPresentation,
	type ToolPresentations,
} from "./tool-presentation.ts";
import { createPsychoscriptController } from "./runtime/psychoscript.ts";
import { notebookFiles } from "./notebook/files.ts";
import { readNotebook } from "./shared/notebook-session.ts";
import { serveNotebook } from "./notebook/serve.ts";
import { notebookPrompt } from "./shared/notebook-file.ts";
import { advertised, discovery, toolCatalogue } from "./catalog/exposure.ts";
import {
	cellRegistrations,
	mediaToolName,
	patchToolName,
	reasoningToolName,
	replaced,
	rolloverToolName,
} from "./catalog/translation.ts";
import { tailorSection } from "./catalog/roam-scaffold.ts";
import { tailorDescription } from "./catalog/roam-descriptions.ts";

const patchParameters = obj({
	input: described(str(), PATCH_SYNTAX),
});

function patchDetails({ changes, exact }: PatchOutcome) {
	const files = changes.slice(0, 3).map((change) => {
		const target =
			change.kind === "update" && change.movePath
				? change.path + " → " + change.movePath
				: change.path;
		return (
			(change.kind === "add" ? "+ " : change.kind === "delete" ? "− " : "~ ") +
			(target.length > 128 ? target.slice(0, 127) + "…" : target)
		);
	});
	return { files, count: changes.length, exact };
}

const reasoningParameters = obj({
	level: oneOf(...AUTO_REASONING_TARGET_LEVELS),
});

const OUT_OF_SCOPE_PATCH_MESSAGE =
	"You can’t use apply_patch on this model. Use another editing tool.";

function buildGuidelines(options: {
	toolExposure: ToolExposure;
	cells: boolean;
	allowShell: boolean;
}): string {
	const native = !options.cells;
	const rules: string[] = [];
	if (native || advertised(options.toolExposure, patchToolName))
		rules.push(
			"apply_patch→targeted edits; reread changed files before patching; one patch/file; batch independent files; finish patches before formatting",
		);
	if (native || advertised(options.toolExposure, mediaToolName))
		rules.push("view_media→inspect local images, audio, videos");
	const cells = cellGuidelines({ typescript: true });
	// Roam's own Code Mode needs only the source rule. It has its own guidance.
	rules.push(...(native ? cells.slice(1, 2) : cells));
	if (native || options.allowShell)
		rules.push(
			"Shell: literal text with backticks/$/quotes→single quotes or <<'EOF', not JSON.stringify()",
		);
	return rules.join("\n");
}

// Durable freezes the request cut before hooks run. Persist first, then project
// the same entry into attempts whose cut predates it (including recovery).
export async function admitReminder(
	conv: Conversation,
	context: Context,
	minutes: number,
	now: number,
) {
	let page = await conv.entries({}, 100, undefined, context);
	let advanced = false;
	scan: for (;;) {
		for (const entry of page.items) {
			if (CompactionEntry.is(entry)) break scan;
			if (TimeReminderEntry.is(entry)) {
				if (!advanced) return entry.model?.[0];
				if (now - entry.data.observedAt < minutes * 60000) return;
				break scan;
			}
			if (
				entry.model?.some(
					(m) =>
						m.role === "user" ||
						(m.role === "assistant" &&
							m.stopReason !== "error" &&
							m.stopReason !== "aborted"),
				)
			)
				advanced = true;
		}
		if (!page.next) break;
		page = await conv.entries({}, 100, page.next, context);
	}
	const message = {
		role: "system" as const,
		content:
			"Current UTC time: " + new Date(now).toISOString().slice(0, 16) + "Z.",
		timestamp: now,
	};
	await conv.commit(async (tx) => {
		await tx.appendEntry(TimeReminderEntry, conv.id, {
			data: { observedAt: now },
			model: [message],
		});
	}, context);
	return message;
}

export default defineFacet((host, self) => {
	host.serve(PccToolPresentation, {
		compose(table, { report }) {
			// Chord's plugin key can be a source directory. The contributing
			// object's declared type uses the same namespace as its tools.
			const own = table.filter(({ plugin, type, value }) => {
				const owner = type && agentKind(type.slice(0, type.lastIndexOf(".")));
				if (
					Object.keys(value).every(
						(id) => id.split("__").slice(0, -2).join("__") === owner,
					)
				)
					return true;
				report({
					message: "A plugin can only present its own tools",
					plugins: [plugin],
				});
				return false;
			});
			const entries = keyedEntries(own, (preferences) => preferences, report);
			return new Map(Array.from(entries, ([id, entry]) => [id, entry.value]));
		},
	});
	host.serve(PccShellChecks, {
		compose: (table) => table.flatMap(({ value }) => (value ? [value] : [])),
	});
	let toolPresentations: () => ToolPresentations = () => new Map();
	let shellChecks: () => readonly ShellCheck[] = () => [];
	host.serve(
		ToolCatalogue,
		(_params, _principal, _admitted, reader) => {
			const harness = reader.registry(SessionHarness);
			const settings = reader.registry(SessionSettings);
			const presentations = reader.registry(PccToolPresentation);
			return {
				list: async (_args, ctx) => {
					const open = await until(
						harness,
						(value) => value !== undefined,
						ctx,
					);
					await open?.ready(ctx);
					const session = settings.value;
					const conversation =
						session?.known &&
						(await open?.durable.conversation(
							conversationId(session.main),
							ctx,
						));
					if (!conversation)
						throw new Error("Session tools are not available yet.");
					const agent = await conversation.agent(ctx);
					return toolCatalogue(
						cellRegistrations(agent, presentations.value, true),
						presentations.value,
					);
				},
			};
		},
		{ admit: admitBySessionAccess(ToolCatalogue) },
	);
	let activeConfig: {
		toolExposure: ToolExposure;
		viewImageFallback: boolean;
		imageDescriptionModel: string;
		autoReasoning: boolean;
		timeReminderMinutes: number;
		modelScope: ModelScopeMode;
		modelOverrides: Readonly<Record<string, boolean>>;
		allowShell: boolean;
		notebook: boolean;
	} = {
		viewImageFallback: false,
		imageDescriptionModel: "",
		autoReasoning: false,
		timeReminderMinutes: 0,
		modelScope: "all",
		modelOverrides: {},
		allowShell: false,
		toolExposure: {},
		notebook: false,
	};
	let currentHarness: OpenHarness | undefined;
	let cells = false;
	/** Whether these settings apply in this session at all. */
	let configured = false;
	let providerTypes = new Map<string, string>();
	const audioProviders = new Set<string>();
	/** OpenAI providers signed in with ChatGPT instead of an API key. */
	const chatGptSignIns = new Set<string>();
	const isChatGptSignIn = (provider: string) => chatGptSignIns.has(provider);
	const allowAudio = (provider: string, modelId: string) =>
		audioProviders.has(provider) &&
		/(?:^|\/)gpt-6\.3-astra(?:$|[-@])/i.test(modelId);
	const getProviderType = (providerId: string): string | undefined =>
		providerTypes.get(providerId);

	function inScope(agent: Agent, api?: string) {
		const ref = agent.model;
		return isModelInScope(
			ref
				? {
						provider: ref.provider,
						providerType: getProviderType(ref.provider),
						api,
						id: ref.modelId,
					}
				: undefined,
			activeConfig.modelScope,
			activeConfig.modelOverrides,
		);
	}
	let inUse = false;
	let ownPersistent = (_owned: boolean) => {};
	const persistentMode = createPersistent(host, {
		contract: persistent,
		offers: ({ provider, model }) =>
			inUse &&
			isModelInScope(
				{ provider, providerType: getProviderType(provider), id: model },
				activeConfig.modelScope,
				activeConfig.modelOverrides,
			),
		runs: (agent, model) => inUse && inScope(agent, model?.api),
	});
	host.serve(PccPersistent, {
		compose: (table) => table.some(({ value }) => value === true),
	});
	contribute(host, pccPlugin.id("persistent-owner"), (part) => {
		const owned = part.writable<true | undefined>(undefined);
		part.contribute(PccPersistent, owned);
		ownPersistent = (next) => owned.set(next || undefined);
		ownPersistent(inUse);
	});
	function setInUse(next: boolean) {
		if (inUse === next) return;
		inUse = next;
		ownPersistent(next);
	}
	const controls = ["exec", "wait"];
	function canExecute(agent: Agent) {
		return (
			cells &&
			controls.every((name) => agent.tools.some((t) => t.name === name))
		);
	}

	// Durable snapshots rendered sections and appends changes. Share discovery only
	// within this preparation, never between requests or across conversations.
	const cellOnly = new Set<string>();
	const catalogues = new WeakMap<object, ReturnType<typeof discovery>>();
	function catalogue(input: { agent: Agent }) {
		if (!canExecute(input.agent) || !inScope(input.agent)) return;
		let result = catalogues.get(input);
		if (!result) {
			result = discovery(
				cellRegistrations(input.agent, toolPresentations(), true),
				activeConfig.allowShell,
				activeConfig.toolExposure,
				toolPresentations(),
			);
			catalogues.set(input, result);
		}
		return result;
	}

	const autoReasoning = createAutoReasoningController({
		getConfig: () => activeConfig,
		getHarness: () => currentHarness,
		getProviderType,
		isChatGptSignIn,
	});

	serveNotebook(host, {
		getHarness: () => currentHarness,
		shared: () => cells && activeConfig.notebook,
	});
	let mainConversation: ReturnType<typeof conversationId> | undefined;
	let workerRuntime: () => WorkerRuntime = () => {
		throw new Error("Execution is not running");
	};
	let acquireShell: () => () => void = () => {
		throw new Error("The shell is not running");
	};
	const psychoscript = createPsychoscriptController({
		allowAudio,
		acquireShell: () => acquireShell(),
		getRuntime: () => workerRuntime(),
		getConfig: () => ({
			...activeConfig,
			presentations: toolPresentations(),
			shellChecks: shellChecks(),
		}),
		getHarness: () => currentHarness,
		getProviderType,
		isChatGptSignIn,
	});

	self.contribute(HarnessPlugins, [
		persistentMode.extension(() => true),
		defineExtension({
			name: pccPlugin.id("hooks"),
			tasks: [psychoscript.deliverShellExit],
			wraps: ["identity", "where", "history", "senders", "mentions", "a2a"].map(
				(key) =>
					wrapSection(key, (native) => ({
						...native,
						tag: false,
						async render(input, context) {
							const text = await native.render(input, context);
							if (text === undefined || native.tag === false) return text;
							const tagged = "<" + key + ">\n" + text + "\n</" + key + ">";
							if (!configured || !inScope(input.agent)) return tagged;
							return tailorSection(
								key,
								tagged,
								catalogue(input)?.references,
								// Until the session is known, keep the main agent's prompt steady.
								mainConversation === undefined ||
									input.conversationId === mainConversation,
							);
						},
					})),
			),
			hooks: [
				hook(GenerationTask, {
					async beforeRequest({ messages }, api, context) {
						if (!configured) return;
						const agent = await api.agent(context);
						const ref = agent.model;
						const model = ref && api.models.getModel(ref.provider, ref.modelId);
						const scoped = inScope(agent, model?.api);
						const execution = scoped && canExecute(agent);
						const reasoningAvailable =
							scoped &&
							!!model &&
							isAutoReasoningSupported(model, isChatGptSignIn(model.provider));
						const callable = cellRegistrations(
							agent,
							toolPresentations(),
							reasoningAvailable,
						);
						const native = new Set(callable.map((t) => t.name));
						native.delete(rolloverToolName);
						for (const [name, presentation] of toolPresentations()) {
							if (presentation.viewMediaFor) native.add(name);
						}
						// Earlier messages must keep hiding a tool after it goes, or every
						// later request resends a changed prefix.
						for (const name of native) cellOnly.add(name);
						const offered = new Set(agent.tools.map((t) => t.name));
						for (const name of cellOnly)
							if (!offered.has(name)) native.add(name);
						const keep = (name: string) =>
							(scoped || (name !== patchToolName && name !== mediaToolName)) &&
							(reasoningAvailable || name !== reasoningToolName) &&
							(execution
								? name !== "codemode" &&
									!replaced.has(name) &&
									!native.has(name)
								: !cells || !controls.includes(name));
						let history = messages.map((m) => {
							if (m.role !== "assistant") return m;
							const content = replayableExecCalls(m.content);
							return content ? { ...m, content } : m;
						});
						const minutes = activeConfig.timeReminderMinutes;
						const open = currentHarness;
						if (!scoped) psychoscript.bindings.forget(api.conversationId);
						if (scoped && (execution || minutes > 0) && open && !open.closing) {
							const conv = await open.durable.conversation(
								api.conversationId,
								context,
							);
							if (conv) {
								const now = api.now();
								const status = execution
									? await psychoscript.bindings.admit(conv, context, now)
									: undefined;
								const reminder =
									minutes > 0
										? await admitReminder(conv, context, minutes, now)
										: undefined;
								for (const notice of [status, reminder]) {
									if (
										notice?.role === "system" &&
										!history.some(
											(m) =>
												m.role === "system" &&
												m.timestamp === notice.timestamp &&
												m.content === notice.content,
										)
									)
										history = [...history, notice];
								}
							}
						}
						return {
							messages: history.map((m) => {
								if (m.role !== "system") return m;
								const sections = { ...m.sections };
								if (execution) delete sections["codemode"];
								else {
									delete sections["pcc-tools"];
									delete sections["pcc-notebook"];
								}
								if (!execution || !reasoningAvailable)
									delete sections["pcc-reasoning"];
								if (!scoped || (!execution && cells))
									delete sections["pcc-guidelines"];
								const message = { ...m, sections };
								if (m.toolsAdded)
									message.toolsAdded = m.toolsAdded
										.filter((t) => keep(t.name))
										.map((t) => (scoped ? tailorDescription(t) : t));
								if (m.toolsRemoved)
									message.toolsRemoved = m.toolsRemoved.filter((t) =>
										keep(t.name),
									);
								return message;
							}),
						};
					},
					afterResponse(message) {
						if (!cells) return;
						message.content =
							recoverExecCalls(message.content) ?? message.content;
					},
					async onRunEnd(_end, api, context) {
						await autoReasoning.settle(api.conversationId, api.models, context);
					},
				}),
			],
		}),
	]);

	// Separate object avoids a HarnessPlugins <-> SessionHarness Chord registry cycle.
	contribute(host, pccPlugin.id("harness-watch"), (part) => {
		const harness = part.registry(SessionHarness);
		part.on(harness, (snap) => {
			const next = snap.kind === "value" ? snap.value : undefined;
			if (currentHarness && next !== currentHarness) {
				void psychoscript.stop();
			}
			currentHarness = next;
		});
	});

	contribute(host, pccPlugin.id("session-watch"), (part) => {
		part.on(part.registry(SessionSettings), ({ value }) => {
			if (value?.known) mainConversation = conversationId(value.main);
		});
	});

	contribute(host, pccPlugin.id("worker"), (object) => {
		const presentations = object.registry(PccToolPresentation);
		toolPresentations = () => presentations.value;
		const checks = object.registry(PccShellChecks);
		shellChecks = () => checks.value;
		const runtime = object.registry(WorkerRuntime);
		workerRuntime = () => runtime.value;
		const busy = object.writable(0);
		object.contribute(WorkerBusy, busy);
		object.open(
			async () => {
				let live = true;
				acquireShell = () => {
					if (!live || runtime.value.ending)
						throw new Error("Execution is shutting down");
					busy.set(busy.value + 1);
					return () => {
						if (live) busy.set(busy.value - 1);
					};
				};
				const unregister = runtime.value.atEnd(async () => psychoscript.stop());
				return async () => {
					live = false;
					try {
						await psychoscript.stop();
					} finally {
						unregister();
					}
				};
			},
			(close) => close(),
		);
		const viewMediaTool = createViewMediaTool({
			allowAudio,
			presentations: () => toolPresentations(),
			getRuntime: () => runtime.value,
			getProviderType,
			getConfig: () => activeConfig,
		});

		thingHarness(object, ModelProvider, (things) => {
			const next = new Map<string, string>();
			audioProviders.clear();
			chatGptSignIns.clear();
			for (const item of things) {
				if (item.ref.state.value.kind === "live") {
					const { providerType, method } = item.ref.info.value;
					next.set(item.thing, providerType);
					if (providerType === "openai" && method === "oauth")
						chatGptSignIns.add(item.thing);
					if (item.kind === "howaboua.openai-responses.provider")
						audioProviders.add(item.thing);
				}
			}
			providerTypes = next;
			return {};
		});

		thingHarness(object, PccSettingsKind, (things) => {
			const nearest = things.at(-1);
			const use = nearest ? withTicks(nearest.ref, "use") : undefined;
			setInUse(!!use);
			if (!use) {
				configured = false;
				void psychoscript.stop();
				cells = false;
				activeConfig = {
					...activeConfig,
					viewImageFallback: false,
					imageDescriptionModel: "",
					autoReasoning: false,
					timeReminderMinutes: 0,
					allowShell: false,
					toolExposure: {},
					notebook: false,
				};
				return {};
			}

			const scope = use.modelScope.value;
			configured = true;
			const overrides = use.modelOverrides.value;
			const runCells = use.cells.value;
			if (
				runCells !== cells ||
				(activeConfig.allowShell && !use.allowShell.value)
			)
				void psychoscript.stop();
			cells = runCells;
			activeConfig = {
				viewImageFallback: use.viewImageFallback.value,
				imageDescriptionModel: use.imageDescriptionModel.value,
				autoReasoning: use.autoReasoning.value,
				timeReminderMinutes: use.timeReminderMinutes.value,
				modelScope: scope,
				modelOverrides: overrides,
				allowShell: use.allowShell.value,
				toolExposure: use.toolExposure.value,
				notebook: use.notebook.value,
			};

			const again = againAll(
				againWhen([use.viewImageFallback], (v) => v),
				againWhen([use.imageDescriptionModel], (v) => v),
				againWhen([use.autoReasoning], (v) => v),
				againWhen([use.timeReminderMinutes], (v) => v),
				againWhen([use.modelScope], (v) => v),
				againWhen([use.modelOverrides], (v) => v),
				againWhen([use.cells], (v) => v),
				againWhen([use.notebook], (v) => v),
				againWhen([use.allowShell], (v) => v),
				againWhen([use.toolExposure], (v) => v),
				persistentMode.again,
			);

			const tools: HarnessTool[] = [];
			tools.push(
				defineTool({
					name: agentTool(PccSettingsKind.name, "apply_patch"),
					description: PATCH_DESCRIPTION,
					parameters: patchParameters,
					subject: (_args, outcome) => ({ patch: outcome?.details ?? null }),
					structuredOutputSchema: unknown(),
					executionMode: "sequential",
					replay: "unsafe",
					async execute(args, api, context) {
						const agent = await api.agent(context);
						const model = agent.model
							? api.models.getModel(agent.model.provider, agent.model.modelId)
							: undefined;
						if (
							!isModelInScope(
								model
									? {
											provider: model.provider,
											providerType: getProviderType(model.provider),
											api: model.api,
											id: model.id,
										}
									: agent.model
										? {
												provider: agent.model.provider,
												providerType: getProviderType(agent.model.provider),
												id: agent.model.modelId,
											}
										: undefined,
								activeConfig.modelScope,
								activeConfig.modelOverrides,
							)
						) {
							throw new Error(OUT_OF_SCOPE_PATCH_MESSAGE);
						}
						if (!api.env)
							throw new Error("apply_patch requires an execution environment");
						const env = patchEnvironment(api.env, context);
						try {
							const outcome = await executePatch(env, args.input);
							return {
								details: patchDetails(outcome),
								output: [
									{
										type: "text" as const,
										text: outcome.exact
											? "OK"
											: "Applied patch. Change details may be incomplete. Inspect the affected paths",
									},
								],
								structuredOutput: {
									status: "success",
									exact: outcome.exact,
									changes: outcome.changes.length,
								} as JsonValue,
								diagnostics: (outcome.serializationWarnings ?? []).map(
									(message) => ({
										severity: "warn" as const,
										message,
									}),
								),
							};
						} catch (error) {
							if (!(error instanceof ExecutePatchError)) throw error;
							const { message, failedTargets } = describeFailure(env, error);
							for (const warning of error.outcome.serializationWarnings ?? []) {
								api.diagnostic({ severity: "warn", message: warning });
							}
							if (!error.hasPartialSuccess())
								throw new Error(message, { cause: error });
							return {
								details: patchDetails(error.outcome),
								output: [{ type: "text" as const, text: message }],
								isError: true,
								structuredOutput: {
									status: "partial_failure",
									failedTargets,
								} as JsonValue,
							};
						}
					},
				}),
			);
			tools.push(viewMediaTool, ...persistentMode.tools());

			if (runCells) tools.push(...psychoscript.tools());

			if (use.autoReasoning.value) {
				tools.push(
					defineTool({
						name: agentTool(PccSettingsKind.name, "change_reasoning"),
						description: AUTO_REASONING_GUIDANCE,
						parameters: reasoningParameters,
						structuredOutputSchema: unknown(),
						executionMode: "sequential",
						replay: "safe",
						async execute(args, api, context) {
							const details = await autoReasoning.adjust(
								args.level,
								api,
								context,
							);
							return {
								output: [
									{
										type: "text" as const,
										text: `${JSON.stringify(details)}\nResets to ${details.floor} when the run ends.`,
									},
								],
								structuredOutput: details as JsonValue,
							};
						},
					}),
				);
			}

			const prompt: NonNullable<HarnessPart["prompt"]>[number][] = [];
			const text = buildGuidelines({
				toolExposure: use.toolExposure.value,
				cells: runCells,
				allowShell: use.allowShell.value,
			});
			prompt.push(
				section("pcc-guidelines", ({ agent }) =>
					inScope(agent) ? text : undefined,
				),
				section("pcc-tools", (input) => catalogue(input)?.prompt),
				section("pcc-notebook", async (input, context) => {
					if (!activeConfig.notebook || !catalogue(input)) return;
					const open = currentHarness;
					const location =
						open &&
						!open.closing &&
						(await open.location(
							conversationKey(input.conversationId),
							context,
						));
					const env = location && (await open.env(location, context));
					if (!env) return;
					try {
						return notebookPrompt(
							await readNotebook(notebookFiles(env, context)),
						);
					} catch {
						// The next cell says what is wrong with the file.
						context.abortSignal?.throwIfAborted();
						return;
					}
				}),
				// Model capabilities are available to beforeRequest, not section renderers.
				section("pcc-reasoning", (input) => catalogue(input)?.reasoning),
			);

			return {
				description:
					"File edits, media inspection, code cells, the project notebook, reasoning effort, runtime guidance, model scope and time reminders",
				tools,
				prompt,
				again,
			};
		});
	});
});
