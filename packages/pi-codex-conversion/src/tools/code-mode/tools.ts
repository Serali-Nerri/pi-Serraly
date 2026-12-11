import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	type CustomToolDiscoveryError,
	discoverCustomToolsFromDirectories,
	getCustomToolsDir,
	getProjectCustomToolsDir,
} from "./custom-tools.js";
import { registerPublicCodeModeTools } from "./public-tools.js";
import {
	SharedCodeModeRuntime,
	type CodeModeToolProvider,
} from "../execution/runtime.js";
import { registerCodeModeEvents } from "./tool-events.js";
import type { CodeModeToolDefinition, NotebookControlResult } from "./types.ts";

// Providers in one extension instance share a process-lifetime host runtime.
// Pi replaces ExtensionAPI registrations on reload, so each API binds its own surface.
const REGISTRATION_KEY = Symbol.for("@howaboua/pi-codex-conversion.code-mode");

interface CodeModeProcessState {
	runtime: SharedCodeModeRuntime;
	boundApis: WeakSet<object>;
}

export interface RegisterCodeModeToolsOptions extends CodeModeToolProvider {}

export interface CodeModeRegistration {
	prepare(ctx?: unknown): Promise<void> | undefined;
	getTools(ctx?: unknown): CodeModeToolDefinition[];
	getPromptTools(ctx?: unknown): CodeModeToolDefinition[];
	notebookStatus(ctx: ExtensionContext): Promise<NotebookControlResult>;
	vmBindingStatus(
		ctx: ExtensionContext,
	): ReturnType<SharedCodeModeRuntime["vmBindingStatus"]>;
	checkpointNotebook(): Promise<void>;
	shutdownHost(): Promise<void>;
	shutdown(): Promise<void>;
}

export async function registerCustomTools(
	pi: ExtensionAPI,
	toolsDir?: string | readonly string[],
	options: { isActive?(ctx: unknown): boolean } = {},
): Promise<CodeModeRegistration> {
	const usesDefaultDirs = toolsDir === undefined;
	const toolsDirs =
		toolsDir === undefined
			? [getCustomToolsDir()]
			: typeof toolsDir === "string"
				? [toolsDir]
				: [...toolsDir];
	let previousErrors = new Map<string, string>();
	return registerCodeModeTools(pi, {
		getTools: (ctx) => {
			const activeDirs =
				usesDefaultDirs && isTrustedProjectContext(ctx)
					? [...toolsDirs, getProjectCustomToolsDir(ctx.cwd)]
					: toolsDirs;
			const discovery = discoverCustomToolsFromDirectories(activeDirs);
			previousErrors = reportCustomToolErrors(
				ctx,
				discovery.errors,
				previousErrors,
			);
			return discovery.tools;
		},
		documentationPath: customToolsDocumentationPath(),
		...options,
	});
}

function reportCustomToolErrors(
	ctx: unknown,
	errors: CustomToolDiscoveryError[],
	previous: Map<string, string>,
): Map<string, string> {
	if (!isExtensionContext(ctx)) return previous;
	const current = new Map(errors.map((error) => [error.path, error.message]));
	for (const error of errors) {
		if (previous.get(error.path) === error.message) continue;
		ctx.ui.notify(`Custom tool disabled: ${error.message}`, "error");
	}
	return current;
}

function isExtensionContext(value: unknown): value is ExtensionContext {
	return Boolean(
		value &&
		typeof value === "object" &&
		"ui" in value &&
		value.ui &&
		typeof value.ui === "object" &&
		"notify" in value.ui &&
		typeof value.ui.notify === "function",
	);
}

function isTrustedProjectContext(value: unknown): value is ExtensionContext {
	return Boolean(
		value &&
		typeof value === "object" &&
		"isProjectTrusted" in value &&
		typeof value.isProjectTrusted === "function" &&
		value.isProjectTrusted(),
	);
}

export async function registerCodeModeTools(
	pi: ExtensionAPI,
	options: RegisterCodeModeToolsOptions,
): Promise<CodeModeRegistration> {
	const runtime = getOrCreateRuntime(pi);
	const providerId = runtime.addProvider(options);
	let active = true;
	return {
		prepare: (ctx) => runtime.prepare(ctx),
		getTools: (ctx) => runtime.collectTools(ctx),
		getPromptTools: (ctx) => runtime.collectPromptTools(ctx),
		vmBindingStatus: (ctx) => runtime.vmBindingStatus(ctx),
		notebookStatus: (ctx) =>
			runtime.controlNotebook(
				{ action: "status", query: "*" },
				{ cwd: ctx.cwd, extensionContext: ctx },
				ctx.signal,
			),
		checkpointNotebook: () => runtime.checkpointNotebook(),
		shutdownHost: () => runtime.shutdownHost(),
		async shutdown() {
			if (!active) return;
			active = false;
			runtime.removeProvider(providerId);
			if (runtime.providers.size === 0) await runtime.shutdownHost();
		},
	};
}

function getOrCreateRuntime(pi: ExtensionAPI): SharedCodeModeRuntime {
	const state = pi.events as typeof pi.events & {
		[REGISTRATION_KEY]?: CodeModeProcessState;
	};
	let processState = state[REGISTRATION_KEY];
	if (!processState) {
		processState = {
			runtime: new SharedCodeModeRuntime(),
			boundApis: new WeakSet(),
		};
		state[REGISTRATION_KEY] = processState;
	}
	if (!processState.boundApis.has(pi)) {
		processState.boundApis.add(pi);
		const publicTools = registerPublicCodeModeTools(pi, processState.runtime);
		registerCodeModeEvents(pi, processState.runtime, publicTools);
	}
	return processState.runtime;
}

function customToolsDocumentationPath(): string {
	const modulePath = fileURLToPath(import.meta.url);
	const packageRoot = dirname(dirname(dirname(dirname(modulePath))));
	return join(packageRoot, "src", "tools", "code-mode", "CUSTOM-TOOLS.md");
}
