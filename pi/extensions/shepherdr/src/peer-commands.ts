import { randomUUID } from "node:crypto";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { readExtensionCommands } from "./command-config.js";

const builtins = {
	quit: "Shut down the agent and close its pane",
	model: "Set model: /model provider/model-id",
	thinking: "Set thinking: /thinking off|minimal|low|medium|high|xhigh",
	name: "Set session name: /name name",
	new: "Start a new session",
	reload: "Reload extensions and resources",
	resume: "Resume a session: /resume session-path",
	compact: "Compact context: /compact [instructions]",
};

export function createPeerCommands(pi: ExtensionAPI) {
	const pending = new Map<
		string,
		{
			session: string | undefined;
			run: (ctx: ExtensionCommandContext) => Promise<void>;
		}
	>();
	let afterTurn: (() => void) | undefined;
	pi.on("session_shutdown", () => {
		afterTurn = undefined;
		pending.clear();
	});
	pi.on("agent_settled", ({ aborted }) => {
		const submit = afterTurn;
		afterTurn = undefined;
		if (!aborted) submit?.();
	});
	function submitBuiltin(
		ctx: ExtensionContext,
		run: (ctx: ExtensionCommandContext) => Promise<void>,
	) {
		const token = randomUUID();
		pending.set(token, { session: ctx.sessionManager.getSessionFile(), run });
		pi.sendUserMessage(`/herdr ${token}`, { expandPromptTemplates: true });
	}
	const available = (configured?: Record<string, string> | "local") => {
		let allowed: Record<string, string> | "local";
		try {
			allowed = configured ?? readExtensionCommands();
		} catch {
			throw new Error(
				"Command permissions could not be read; built-in commands remain available. Ask the user to check Shepherdr's Agent commands settings",
			);
		}
		return Object.entries(builtins)
			.filter(([name]) => allowed !== "local" || name !== "quit")
			.map(([name, description]) => ({ name, description }))
			.concat(
				pi.getCommands().flatMap((entry) => {
					if (
						entry.source !== "extension" ||
						Object.hasOwn(builtins, entry.name)
					)
						return [];
					if (allowed === "local")
						return [{ name: entry.name, description: entry.description ?? "" }];
					const description = allowed[entry.name];
					return Object.hasOwn(allowed, entry.name) && description !== undefined
						? [{ name: entry.name, description }]
						: [];
				}),
			);
	};
	return {
		available,
		submitBuiltin,
		queueSelf(text: string, ctx: ExtensionContext) {
			const [name, args] = parseCommand(text);
			if (name === "quit") throw new Error("You can’t quit your own session");
			if (afterTurn)
				throw new Error("A command is already queued for this turn");
			if (Object.hasOwn(builtins, name)) {
				const run = prepareBuiltin(pi, name, args, ctx);
				afterTurn = () => submitBuiltin(ctx, run);
			} else {
				if (!pi.getCommands().some((entry) => entry.name === name))
					throw new Error("Unknown session command, skill or prompt template");
				afterTurn = () =>
					pi.sendUserMessage(text, { expandPromptTemplates: true });
			}
		},
		async handle(args: string, ctx: ExtensionCommandContext): Promise<boolean> {
			const intent = pending.get(args);
			if (!intent) return false;
			pending.delete(args);
			if (ctx.sessionManager.getSessionFile() !== intent.session)
				throw new Error("Target session changed; resolve the target again");
			await intent.run(ctx);
			return true;
		},
		prepare(
			text: string,
			ctx: ExtensionContext,
		): { command: boolean; submit: () => void } {
			const [name, args] = parseCommand(text);
			if (Object.hasOwn(builtins, name)) {
				if (name !== "quit" && !ctx.isIdle())
					throw new Error("Target is busy; retry after it settles");
				const run = prepareBuiltin(pi, name, args, ctx);
				return {
					command: true,
					submit: () => submitBuiltin(ctx, run),
				};
			}
			const commands = pi.getCommands();
			const entry = commands.find((entry) => entry.name === name);
			let allowed: Record<string, string> = {};
			try {
				allowed = readExtensionCommands();
			} catch (error) {
				ctx.ui.notify(`Extension commands disabled: ${String(error)}`, "error");
			}
			if (
				!entry ||
				(entry.source === "extension" && !Object.hasOwn(allowed, name))
			) {
				throw new Error(
					`Command /${name} is unavailable. Available commands:\n${available(
						allowed,
					)
						.map(({ name, description }) => `/${name}: ${description}`)
						.join("\n")}`,
				);
			}
			return {
				command: entry.source === "extension",
				submit: () =>
					pi.sendUserMessage(text, {
						expandPromptTemplates: true,
						deliverAs: "steer",
					}),
			};
		},
	};
}

function parseCommand(text: string) {
	const space = text.indexOf(" ");
	return [
		text.slice(1, space < 0 ? undefined : space),
		space < 0 ? "" : text.slice(space + 1).trim(),
	] as const;
}

function prepareBuiltin(
	pi: ExtensionAPI,
	name: string,
	args: string,
	ctx: ExtensionContext,
): (ctx: ExtensionCommandContext) => Promise<void> {
	if (["quit", "new", "reload"].includes(name) && args)
		throw new Error(`/${name} takes no arguments`);
	switch (name) {
		case "quit":
			return async (ctx) => ctx.shutdown();
		case "new":
			return async (ctx) => {
				if ((await ctx.newSession()).cancelled)
					throw new Error("New session cancelled");
			};
		case "reload":
			return async (ctx) => {
				await ctx.reload();
			};
		case "resume":
			if (!args) throw new Error("Use /resume session-path");
			return async (ctx) => {
				if ((await ctx.switchSession(args)).cancelled)
					throw new Error("Session switch cancelled");
			};
		case "name":
			if (!args) throw new Error("Use /name name");
			return async () => pi.setSessionName(args);
		case "thinking": {
			if (
				args !== "off" &&
				args !== "minimal" &&
				args !== "low" &&
				args !== "medium" &&
				args !== "high" &&
				args !== "xhigh"
			)
				throw new Error(builtins.thinking);
			return async () => pi.setThinkingLevel(args);
		}
		case "model": {
			const model = ctx.modelRegistry
				.getAvailable()
				.find((model) => `${model.provider}/${model.id}` === args);
			if (!model)
				throw new Error(
					`Use /model provider/model-id. Available: ${ctx.modelRegistry
						.getAvailable()
						.map((model) => `${model.provider}/${model.id}`)
						.join(", ")}`,
				);
			return async () => {
				if (!(await pi.setModel(model)))
					throw new Error("Model unavailable; choose another model");
			};
		}
		case "compact":
			return async (ctx) =>
				ctx.compact({
					...(args ? { customInstructions: args } : {}),
					onError: (error) =>
						ctx.ui.notify(`Compaction failed: ${error.message}`, "error"),
				});
		default:
			throw new Error(`Unsupported command /${name}`);
	}
}
