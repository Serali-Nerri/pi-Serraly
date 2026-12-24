import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

import {
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
	createEventBus,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

import {
	isBundlePin,
	packages,
	root,
} from "../../../scripts/lib/workspace.mjs";

async function pathExists(path) {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

async function readJson(path) {
	try {
		return JSON.parse(await readFile(path, "utf8"));
	} catch (error) {
		return {
			readError: error instanceof Error ? error.message : String(error),
		};
	}
}

function repoPath(directory, path) {
	return relative(directory, path).split(sep).join("/");
}

async function normalizePackagePath(directory, packageEntries, targetPath) {
	let resolved = targetPath;
	try {
		resolved = await realpath(targetPath);
	} catch (error) {
		if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
	}
	for (const entry of packageEntries) {
		for (const prefix of [entry.realDirectory, entry.directory]) {
			if (resolved === prefix || resolved.startsWith(prefix + sep)) {
				return repoPath(
					directory,
					join(entry.directory, relative(prefix, resolved)),
				);
			}
		}
	}
	return repoPath(directory, targetPath);
}

function restoreEnvironment(name, value) {
	if (value === undefined) {
		delete process.env[name];
	} else {
		process.env[name] = value;
	}
}

/**
 * Run the released Pi host loader and lifecycle against the individual package
 * directories under `directory`, without their optional aggregate. No model is
 * selected or prompted; writes stay inside a disposable temporary directory.
 */
export function runRuntimeAcceptance({ directory = root } = {}) {
	return runAcceptance(directory, false);
}

export function runAggregateRuntimeAcceptance({ directory = root } = {}) {
	return runAcceptance(directory, true);
}

async function runAcceptance(directory, aggregate) {
	const workspace = await mkdtemp(join(tmpdir(), "pi-serraly-runtime-"));
	const cwd = join(workspace, "project");
	const agentDir = join(workspace, "agent");
	await Promise.all([
		mkdir(cwd, { recursive: true }),
		mkdir(agentDir, { recursive: true }),
	]);
	// Exercise explicit Notes and Board settings in an isolated directory.
	await writeFile(
		join(agentDir, "pi-agent-comms.json"),
		JSON.stringify({
			notes: { active: "all", normalCompaction: false },
			board: { enabledGlobally: true },
		}),
	);

	const savedEnv = {
		PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
		HERDR_ENV: process.env.HERDR_ENV,
		HERDR_SOCKET_PATH: process.env.HERDR_SOCKET_PATH,
	};
	process.env.PI_CODING_AGENT_DIR = agentDir;
	delete process.env.HERDR_ENV;
	delete process.env.HERDR_SOCKET_PATH;

	let runtime;
	let report;

	try {
		const packageEntries = [];
		for (const entry of await packages(directory)) {
			if (!entry.manifest.pi || (entry.name === "pi-extensions") !== aggregate)
				continue;
			packageEntries.push({
				name: entry.manifest.name,
				directory: entry.directory,
				realDirectory: await realpath(entry.directory),
			});
		}
		if (!aggregate) {
			// Root dependencies also include optional extensions and Roam plugins.
			const rootManifest = JSON.parse(
				await readFile(join(directory, "package.json"), "utf8"),
			);
			for (const name of Object.keys(rootManifest.dependencies).filter(
				isBundlePin,
			)) {
				const logicalDir = join(directory, "node_modules", ...name.split("/"));
				const manifest = JSON.parse(
					await readFile(join(logicalDir, "package.json"), "utf8"),
				);
				packageEntries.push({
					name: manifest.name,
					directory: logicalDir,
					realDirectory: await realpath(logicalDir),
				});
			}
		}
		// Suggestions snapshots the session leaf after the other settled handlers.
		packageEntries.sort(
			(left, right) =>
				Number(left.name === "@howaboua/pi-suggestions") -
					Number(right.name === "@howaboua/pi-suggestions") ||
				left.name.localeCompare(right.name),
		);

		const authPath = join(agentDir, "auth.json");
		const modelRuntime = await ModelRuntime.create({
			authPath,
			modelsPath: null,
			allowModelNetwork: false,
			refreshOnCreate: false,
		});
		const settingsManager = SettingsManager.inMemory({});
		const sessionManager = SessionManager.inMemory(cwd);
		const extensionEventBus = createEventBus();
		const runtimeErrors = [];

		runtime = await createAgentSessionRuntime(
			async (options) => {
				const services = await createAgentSessionServices({
					cwd,
					agentDir,
					modelRuntime,
					settingsManager,
					resourceLoaderOptions: {
						eventBus: extensionEventBus,
						noExtensions: true,
						noSkills: true,
						noPromptTemplates: true,
						noThemes: true,
						noContextFiles: true,
						additionalExtensionPaths: packageEntries.map(
							(entry) => entry.directory,
						),
					},
				});
				const created = await createAgentSessionFromServices({
					services,
					sessionManager: options.sessionManager,
					noTools: "all",
					thinkingLevel: "off",
				});
				return { ...created, services, diagnostics: services.diagnostics };
			},
			{ cwd, agentDir, sessionManager },
		);

		const session = runtime.session;
		const loaded = session.resourceLoader.getExtensions();
		const extensions = await Promise.all(
			loaded.extensions.map(async (extension) => {
				const path = await normalizePackagePath(
					directory,
					packageEntries,
					extension.path,
				);
				const entry = packageEntries.find((entry) => {
					const prefix = repoPath(directory, entry.directory);
					return path === prefix || path.startsWith(prefix + "/");
				});
				return { path, package: entry?.name };
			}),
		);
		const lastExtension = extensions.at(-1)?.path;
		extensions.sort((left, right) => left.path.localeCompare(right.path));

		await session.bindExtensions({
			onError(error) {
				runtimeErrors.push({
					extensionPath: error.extensionPath,
					event: error.event,
					error: error.error,
				});
			},
		});

		const runner = session.extensionRunner;
		const rawTools = runner
			.getAllRegisteredTools()
			.map((registered) => registered.definition.name);
		const rawCommands = runner
			.getRegisteredCommands()
			.map((command) => command.name);

		const codeModeProviders = [];
		extensionEventBus.emit(
			"@howaboua/pi-codex-conversion.extension-code-mode-tools/v1",
			{
				context: undefined,
				refreshGates: false,
				add(provider, active) {
					codeModeProviders.push({ provider, active });
				},
			},
		);
		const codeModeTools = codeModeProviders.flatMap(({ provider, active }) =>
			provider(undefined).map((tool) => ({
				active,
				name: tool.topLevelName ?? tool.name,
				discovery: tool.discovery,
				deferLoading: tool.deferLoading,
			})),
		);
		const activeCodeModeTools = codeModeTools.filter((tool) => tool.active);
		report = {
			extensions,
			lastExtension,
			tools: rawTools.sort(),
			commands: rawCommands.sort(),
			optionalIntegrations: {
				codeMode: {
					providers: codeModeProviders.length,
					allToolNames: [
						...new Set(codeModeTools.map((tool) => tool.name)),
					].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
					activeToolNames: [
						...new Set(activeCodeModeTools.map((tool) => tool.name)),
					].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
					deferredEmptyCalls: activeCodeModeTools
						.filter((tool) => tool.deferLoading && tool.discovery === "empty")
						.map((tool) => tool.name),
				},
			},
			...(aggregate
				? {}
				: await probeIndividualRuntime(runtime, {
						directory,
						packageEntries,
						cwd,
						agentDir,
						authPath,
						extensions,
					})),
		};

		await runtime.dispose();
		runtime = undefined;
		report.loadErrors = await Promise.all(
			loaded.errors.map(async (error) => ({
				path: await normalizePackagePath(directory, packageEntries, error.path),
				error: error.error,
			})),
		);
		report.runtimeErrors = await Promise.all(
			runtimeErrors.map(async (error) => ({
				extension: await normalizePackagePath(
					directory,
					packageEntries,
					error.extensionPath,
				),
				event: error.event,
				error: error.error,
			})),
		);
		const postShutdownCodeModeProviders = [];
		extensionEventBus.emit(
			"@howaboua/pi-codex-conversion.extension-code-mode-tools/v1",
			{
				context: undefined,
				refreshGates: false,
				add(provider) {
					postShutdownCodeModeProviders.push(provider);
				},
			},
		);
		report.shutdownCleanup = {
			codeModeProviders: postShutdownCodeModeProviders.length,
		};
		report.runtimeDisposed = true;
		return report;
	} finally {
		if (runtime) {
			await runtime.dispose().catch(() => {});
		}
		await rm(workspace, { recursive: true, force: true });
		restoreEnvironment("PI_CODING_AGENT_DIR", savedEnv.PI_CODING_AGENT_DIR);
		restoreEnvironment("HERDR_ENV", savedEnv.HERDR_ENV);
		restoreEnvironment("HERDR_SOCKET_PATH", savedEnv.HERDR_SOCKET_PATH);
		if (report) {
			report.workspaceRemoved = !(await pathExists(workspace));
		}
	}
}

/** @param {Awaited<ReturnType<typeof createAgentSessionRuntime>>} runtime */
async function probeIndividualRuntime(
	runtime,
	{ directory, packageEntries, cwd, agentDir, authPath, extensions },
) {
	const { extensionRunner: runner, resourceLoader } = runtime.session;
	const registeredTools = new Map(
		runner
			.getAllRegisteredTools()
			.map((registered) => [registered.definition.name, registered.definition]),
	);
	const prompts = resourceLoader
		.getPrompts()
		.prompts.map((prompt) => prompt.name)
		.sort();
	const { skills, diagnostics: skillDiagnostics } = resourceLoader.getSkills();
	const projectEntries = await readdir(cwd);
	const abortController = new AbortController();
	const execTool = registeredTools.get("exec_command");
	const applyPatchTool = registeredTools.get("apply_patch");
	if (!execTool || !applyPatchTool) {
		throw new Error(
			"conversion tools were not registered before execution probes",
		);
	}
	const execResult = await execTool.execute(
		"runtime-acceptance-exec",
		{
			cmd: "printf 'runtime-probe-ok\\n'",
			workdir: cwd,
			yield_time_ms: 30_000,
		},
		undefined,
		undefined,
		runner.createToolContext("runtime-acceptance-exec", abortController.signal),
	);
	const patchResult = await applyPatchTool.execute(
		"runtime-acceptance-patch",
		{
			input:
				"*** Begin Patch\n*** Add File: runtime-probe.txt\n+runtime-probe-ok\n*** End Patch\n",
		},
		undefined,
		undefined,
		runner.createToolContext(
			"runtime-acceptance-patch",
			abortController.signal,
		),
	);
	const patchedFile = await readFile(join(cwd, "runtime-probe.txt"), "utf8");
	const execution = {
		execCommand: {
			exitCode: execResult.details?.exit_code,
			output: execResult.details?.output,
			sessionId: execResult.details?.session_id ?? null,
			isError: execResult.isError ?? false,
		},
		applyPatch: {
			status: patchResult.details?.status,
			createdFiles: patchResult.details?.result?.createdFiles ?? [],
			fileText: patchedFile,
			isError: patchResult.isError ?? false,
		},
	};
	const profilesDir = join(agentDir, "shepherdr", "profiles");
	const profiles = await readdir(profilesDir, { withFileTypes: true })
		.then((entries) =>
			entries
				.filter((entry) => entry.isDirectory())
				.map((entry) => entry.name)
				.sort(),
		)
		.catch(() => []);

	const boardDir = packageEntries.find(
		(entry) => entry.name === "@thelya/pi-agent-comms",
	)?.directory;
	const viewerDir = join(boardDir, "dist", "viewer");
	const viewerModule = await import(
		pathToFileURL(join(viewerDir, "server.js")).href
	);
	const viewerAssets = {};
	for (const asset of ["web/index.html", "web/app.js", "web/style.css"]) {
		viewerAssets[asset] = (await readFile(join(viewerDir, asset))).byteLength;
	}
	const conversionDir = packageEntries.find(
		(entry) => entry.name === "@thelya/pi-codex-conversion",
	)?.directory;
	const bashWasm = await readFile(
		join(conversionDir, "vendor", "tree-sitter-bash", "tree-sitter-bash.wasm"),
	);
	const providerDir = packageEntries.find(
		(entry) => entry.name === "@howaboua/pi-codex-provider",
	)?.directory;
	const tokenizerDir = join(providerDir, "vendor", "js-tiktoken");
	const [{ Tiktoken }, { default: ranks }] = await Promise.all([
		import(pathToFileURL(join(tokenizerDir, "lite.js")).href),
		import(pathToFileURL(join(tokenizerDir, "ranks", "o200k_base.js")).href),
	]);
	const tokenizer = new Tiktoken(ranks);
	const tokens = tokenizer.encode("runtime-probe-ok");

	const voiceDir = packageEntries.find(
		(entry) => entry.name === "@howaboua/pi-live-voice",
	)?.directory;
	const hostSettingsEntry = createRequire(
		join(voiceDir, "package.json"),
	).resolve("@howaboua/pi-live-voice/host-settings");
	const { hostSettings } = await import(pathToFileURL(hostSettingsEntry).href);
	const voiceSettings = await hostSettings({ agentDir, models: [] });

	return {
		packageDirectories: packageEntries
			.map((entry) => repoPath(directory, entry.directory))
			.sort(),
		extensionCount: extensions.length,
		prompts,
		skills: await Promise.all(
			skills.map(async (skill) => ({
				name: skill.name,
				path: await normalizePackagePath(
					directory,
					packageEntries,
					skill.filePath,
				),
				explicitOnly: skill.disableModelInvocation,
			})),
		),
		skillDiagnostics,
		projectEntries,
		execution,
		config: {
			autoTrees: await readJson(join(agentDir, "pi-auto-trees.json")),
			ask: await readJson(join(agentDir, "ask.json")),
		},
		profiles,
		profileMarker: await pathExists(
			join(agentDir, "shepherdr", ".profiles-initialized"),
		),
		viewer: {
			protocol: viewerModule.PROTOCOL,
			startServer: typeof viewerModule.startServer,
			assets: viewerAssets,
			indexReferencesAssets: (
				await readFile(join(viewerDir, "web", "index.html"), "utf8")
			).includes('src="/app.js"'),
		},
		resources: {
			bashWasm: {
				bytes: bashWasm.byteLength,
				valid: WebAssembly.validate(bashWasm),
			},
			codexTokenizer: {
				tokenCount: tokens.length,
				text: tokenizer.decode(tokens),
			},
			voiceHostSettings: {
				entry: await normalizePackagePath(
					directory,
					packageEntries,
					hostSettingsEntry,
				),
				configFile: repoPath(agentDir, voiceSettings.identity.configPath),
				scope: voiceSettings.scope,
			},
		},
		authFileExists: await pathExists(authPath),
		authFile: await readJson(authPath),
		modelFallbackMessage: runtime.modelFallbackMessage ?? null,
	};
}
