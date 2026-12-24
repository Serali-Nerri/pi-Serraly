import {
	BACKGROUND_CONTEXT,
	awaitWithContext,
	type Context,
	type JsonObject,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type {
	Agent,
	ToolExecutionApi,
} from "@earendil-works/pi-roam/v1/worker";
import { Host } from "psychoscript";
import { rememberCommandOutput } from "../shared/cell-text.ts";
import type { ToolExposure } from "../contract.ts";
import type { ToolPresentations } from "../tool-presentation.ts";
export type CellToolSettings = {
	presentations: ToolPresentations;
	shellChecks: readonly ShellCheck[];
	allowShell: boolean;
	toolExposure: ToolExposure;
};
import { ExecutionMetadata } from "./execution-metadata.ts";
import { shellContracts } from "../shell/command.ts";
import type { ShellCheck } from "../shell-check.ts";
import type { ShellSessions } from "../shell/sessions.ts";
import {
	translate,
	callDiagnostic,
	patchToolName,
	rolloverToolName,
	directSignature,
	resolveCall,
	outline,
	actionTool,
	cellReferences,
	describeRoute,
	describeTool,
} from "../catalog/translation.ts";

function builtinUsage(tool: (typeof shellContracts)[number]) {
	return describeTool({ name: tool.name, grouped: false }, tool);
}

function isArguments(value: unknown): value is JsonObject {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		Object.getPrototypeOf(value) === Object.prototype
	);
}

type Invocation = {
	readonly api: ToolExecutionApi;
	readonly context: Context;
	readonly pending: Set<Promise<unknown>>;
};

// Durable owns nested calls only until their parent execute() returns. Stop admitting
// work before yielding, drain admitted calls, then use the next wait's authority.
export class CellTools {
	readonly activity: ExecutionMetadata;
	/** The next context's first message, once this cell asked for one. */
	handoff: string | undefined;
	/** Ends the cell as `exit()` does. */
	leave: () => void = () => {};
	#invocation: Invocation | undefined;
	#draining = false;
	#ready = Promise.withResolvers<void>();
	#catalog = translate([]);
	#public = translate([]);
	#raw = new Map<string, Agent["callable"][number]>();
	#initial: Map<string, string> | undefined;

	identity(name: string) {
		return this.#initial?.get(name);
	}
	pin(aliases: Map<string, string>) {
		for (const [name, id] of this.#initial ?? [])
			if (!aliases.has(name)) aliases.set(name, id);
	}
	readonly #settings: () => CellToolSettings;

	readonly #shells: ShellSessions;
	constructor(
		settings: () => CellToolSettings,
		shells: ShellSessions,
		source: string,
	) {
		this.activity = new ExecutionMetadata(source);
		this.#shells = shells;
		this.#settings = settings;
	}

	attach(api: ToolExecutionApi, context: Context, callable: Agent["callable"]) {
		if (this.#invocation || this.#draining)
			throw new Error("Another invocation is already waiting for this cell");
		// Resolve aliases before applying permissions so a disabled name cannot be reassigned.
		const { presentations, toolExposure: modes } = this.#settings();
		this.#public = translate(callable, presentations);
		this.#raw.clear();
		for (const [name, route] of this.#public) {
			const members = route.members.filter((t) => modes[t.name] !== "disabled");
			if (!members.length) this.#public.delete(name);
			else this.#public.set(name, { ...route, members });
			for (const tool of members) this.#raw.set(tool.name, tool);
		}
		this.#catalog = new Map(this.#public);
		for (const [name, tool] of this.#raw)
			if (
				!this.#catalog.has(name) &&
				!["shell", "exec_command", "write_stdin"].includes(name)
			)
				this.#catalog.set(name, { name, members: [tool], grouped: false });
		const current = new Map(
			Array.from(this.#catalog, ([name, route]) => [
				name,
				JSON.stringify([
					route.grouped,
					route.members.map((t) => t.name).sort(),
				]),
			]),
		);
		if (this.#settings().allowShell)
			for (const tool of shellContracts)
				current.set(tool.name, "private:shell");
		this.#initial ??= current;
		for (const [name, id] of current)
			if (this.identity(name) !== id) this.#catalog.delete(name);
		this.#invocation = { api, context, pending: new Set() };
		this.#ready.resolve();
	}

	get hasPendingCalls() {
		return !!this.#invocation?.pending.size;
	}

	async detach() {
		const current = this.#invocation;
		this.#invocation = undefined;
		this.#ready = Promise.withResolvers<void>();
		this.#draining = true;
		try {
			if (current) await Promise.allSettled(current.pending);
		} finally {
			this.#draining = false;
		}
	}

	contracts() {
		const references = cellReferences(this.#public);
		const entries = this.#listed().map((route) => ({
			name: route.name,
			description: describeRoute(route, references),
		}));
		for (const tool of this.#builtins())
			entries.push({
				name: tool.name,
				description: builtinUsage(tool),
			});
		return entries;
	}

	#listed() {
		return Array.from(this.#public.values()).filter(
			({ name }) => name !== rolloverToolName,
		);
	}

	#builtins() {
		return [...(this.#settings().allowShell ? shellContracts : [])];
	}

	inspect(args: readonly unknown[]) {
		const [name, action] = args;
		const builtins = this.#builtins();
		if (!args.length)
			return [
				...this.#listed().map((route) => route.name),
				...builtins.map((t) => t.name),
			]
				.filter(
					(n) => this.#catalog.has(n) || builtins.some((t) => t.name === n),
				)
				.sort()
				.join(" ");
		if (
			args.length > 2 ||
			typeof name !== "string" ||
			!name ||
			(args.length === 2 && typeof action !== "string")
		)
			throw Host.fail(
				"TypeError",
				"Use api(), api(name) or api(group, action)",
			);
		const references = cellReferences(this.#public);
		const route = this.#catalog.get(name);
		if (action !== undefined) {
			const tool = route && actionTool(route, action);
			if (!route || !tool)
				throw Host.fail(
					"Error",
					"Unknown action " + name + "." + String(action),
				);
			return describeTool(route, tool, references);
		}
		const builtin = builtins.find((t) => t.name === name);
		if (builtin) return builtinUsage(builtin);
		if (route) return describeRoute(route, references);
		// Native Roam sections can refer to a registered namespace.
		if (name.includes("__")) {
			const calls = Array.from(this.#public.values()).flatMap((route) =>
				route.members
					.filter((tool) => tool.name.startsWith(name + "__"))
					.map(
						(tool) =>
							directSignature(route.name, route.grouped, tool) +
							" — " +
							references(outline(tool.description)),
					),
			);
			if (calls.length) return calls.join("\n");
		}
		throw Host.fail("Error", "Unknown tool: " + name);
	}

	names() {
		return [...this.#catalog.keys(), ...this.#builtins().map((t) => t.name)];
	}

	/** Other plugins get their say through a tool call their hooks see. */
	async #checkedShell(
		name: string,
		input: JsonObject,
		api: ToolExecutionApi,
		signal: AbortSignal,
		context: Context,
	) {
		for (const { applies, tool } of this.#settings().shellChecks) {
			if (!applies(name, input)) continue;
			const { diagnostics, isError, structuredOutput } = await api.executeTool(
				tool,
				{ name, input },
				withAbortSignal(signal, context),
			);
			if (!isError) continue;
			const said = diagnostics.map(({ message }) => message).join("\n");
			throw new Error(
				said ||
					(typeof structuredOutput === "string" && structuredOutput) ||
					"This command isn't allowed. Nothing ran.",
			);
		}
		return this.#shells.invoke(name, input, api, signal);
	}

	async invoke(name: string, args: readonly unknown[], signal: AbortSignal) {
		while (!this.#invocation) {
			await awaitWithContext(
				this.#ready.promise,
				withAbortSignal(signal, BACKGROUND_CONTEXT),
			);
		}
		const { api, context, pending } = this.#invocation;
		signal.throwIfAborted();
		context.abortSignal?.throwIfAborted();
		// A saved function or a cell resumed after a permission change must use this invocation's catalog.
		const route = this.#catalog.get(name);
		const argument = args.length === 0 ? {} : args[0];
		let input: unknown = argument;
		if (
			typeof argument === "string" &&
			route?.members[0]?.name === patchToolName
		) {
			input = { input: argument };
		}
		if (args.length > 1 || !isArguments(input))
			throw Host.fail("TypeError", name + " expects one argument object");
		const activeSignal = context.abortSignal
			? AbortSignal.any([context.abortSignal, signal])
			: signal;
		if (
			this.#settings().allowShell &&
			shellContracts.some((t) => t.name === name)
		) {
			const end = this.activity.start(name, input, {
				envId: api.env?.id,
				cwd: api.env?.cwd,
			});
			const call = this.#checkedShell(name, input, api, activeSignal, context);
			pending.add(call);
			try {
				const result = await call;
				end(result, false);
				return result;
			} catch (error) {
				end(undefined, true);
				const message = error instanceof Error ? error.message : String(error);
				this.activity.fail(name, message);
				throw Host.fail("Error", message);
			} finally {
				pending.delete(call);
			}
		}
		if (!route) throw Host.fail("Error", "Unavailable tool: " + name);
		const resolved = resolveCall(route, input, cellReferences(this.#public));
		if ("discovery" in resolved) return resolved.discovery;
		if (this.#settings().toolExposure[resolved.target] === "disabled")
			throw Host.fail("Error", "Unavailable tool: " + name);
		const end = this.activity.start(
			resolved.target,
			resolved.input,
			route.grouped ? {} : { cellName: name },
		);
		const call = api.executeTool(
			resolved.target,
			resolved.input,
			withAbortSignal(activeSignal, context),
		);
		pending.add(call);
		try {
			const result = await call.catch((error: unknown) => {
				end(undefined, true);
				throw error;
			});
			end(result.structuredOutput, result.isError, result.subject);
			if (
				result.isError &&
				!(result.structured && result.structuredOutput !== undefined)
			) {
				const message = result.diagnostics
					.filter((d) => d.severity === "error")
					.map((d) => callDiagnostic(route, resolved.target, d))
					.join("\n");
				const reported =
					message ||
					(typeof result.structuredOutput === "string" &&
						result.structuredOutput) ||
					name + " failed";
				this.activity.fail(name, reported);
				throw Host.fail("Error", reported);
			}
			if (resolved.target === rolloverToolName) {
				const { details } = result;
				if (
					details &&
					typeof details === "object" &&
					"handoff" in details &&
					typeof details["handoff"] === "string"
				) {
					this.handoff = details["handoff"];
					this.leave();
					throw Host.fail("Exit", "__PCC_EXIT__");
				}
			}
			return result.structuredOutput;
		} finally {
			pending.delete(call);
		}
	}
}

export function toolGlobals(
	current: (key?: string) => CellTools | undefined,
	resolved: Map<string, string>,
	commandOutputs: Map<string, boolean>,
) {
	return {
		api: Host.fn((args: readonly unknown[], call) =>
			current(call.key)?.inspect(args),
		),
		tools: Host.namespace({
			keys: (path) => (path.length ? [] : (current()?.names() ?? [])),
			resolve: (path) => {
				const name = path[0];
				const active = current();
				if (
					path.length !== 1 ||
					!name ||
					!(active ? active.names().includes(name) : resolved.has(name))
				)
					return Host.missing("Unknown tool: " + path.join("."));

				return Host.fn(
					async (args: readonly unknown[], call) => {
						const cell = current(call.key);
						if (!cell) throw Host.fail("Error", "No active cell");
						if (
							!cell.names().includes(name) ||
							cell.identity(name) !== resolved.get(name)
						)
							throw Host.fail(
								"Error",
								"Changed tool: " +
									name +
									". Use its registered name or reset the session.",
							);
						const result = await cell.invoke(name, args, call.signal);
						if (cell.identity(name) === "private:shell")
							rememberCommandOutput(commandOutputs, result, true);
						return result;
					},
					{ type: "async" },
				);
			},
		}),
	};
}
