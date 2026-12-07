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

import { packages, root } from "../../../scripts/lib/workspace.mjs";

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

function findPackageEntry(packageEntries, resolved) {
	return packageEntries.find(
		(entry) =>
			resolved === entry.realDirectory ||
			resolved.startsWith(`${entry.realDirectory}${sep}`),
	);
}

async function normalizePackagePath(directory, packageEntries, targetPath) {
	const resolved = await realpath(targetPath);
	const entry = findPackageEntry(packageEntries, resolved);
	return repoPath(
		directory,
		entry
			? join(entry.directory, relative(entry.realDirectory, resolved))
			: targetPath,
	);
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
export async function runRuntimeAcceptance({ directory = root } = {}) {
	const workspace = await mkdtemp(join(tmpdir(), "pi-serraly-runtime-"));
	const cwd = join(workspace, "project");
	const agentDir = join(workspace, "agent");
	await Promise.all([
		mkdir(cwd, { recursive: true }),
		mkdir(agentDir, { recursive: true }),
	]);
	// Exercise both opt-in Agent Comms surfaces without changing real user settings.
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
		const rootManifest = JSON.parse(
			await readFile(join(directory, "package.json"), "utf8"),
		);
		const packageEntries = [];
		for (const entry of await packages(directory)) {
			if (entry.name === "pi-extensions") continue;
			packageEntries.push({
				name: entry.name,
				directory: entry.directory,
				realDirectory: await realpath(entry.directory),
			});
		}
		for (const pkgName of Object.keys(rootManifest.dependencies ?? {})) {
			const logicalDir = join(directory, "node_modules", ...pkgName.split("/"));
			const manifest = JSON.parse(
				await readFile(join(logicalDir, "package.json"), "utf8"),
			);
			if (manifest.pi?.extensions?.length || manifest.pi?.skills?.length) {
				packageEntries.push({
					name: pkgName.split("/").at(-1),
					directory: logicalDir,
					realDirectory: await realpath(logicalDir),
				});
			}
		}
		packageEntries.sort((left, right) => left.name.localeCompare(right.name));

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
				const entry = findPackageEntry(
					packageEntries,
					await realpath(extension.path),
				);
				return {
					path: await normalizePackagePath(
						directory,
						packageEntries,
						extension.path,
					),
					package: entry?.name,
				};
			}),
		);
		extensions.sort((left, right) => left.path.localeCompare(right.path));

		await session.bindExtensions({
			onError(error) {
				runtimeErrors.push({
					extension: repoPath(directory, error.extensionPath),
					event: error.event,
					error: error.error,
				});
			},
		});

		const runner = session.extensionRunner;
		const registeredTools = new Map(
			runner
				.getAllRegisteredTools()
				.map((registered) => [
					registered.definition.name,
					registered.definition,
				]),
		);
		const tools = runner
			.getAllRegisteredTools()
			.map((registered) => registered.definition.name)
			.sort();
		const commands = runner
			.getRegisteredCommands()
			.map((command) => command.name)
			.sort();
		const prompts = session.resourceLoader
			.getPrompts()
			.prompts.map((prompt) => prompt.name)
			.sort();
		const { skills, diagnostics: skillDiagnostics } =
			session.resourceLoader.getSkills();
		const projectEntries = await readdir(cwd);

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
		const resolvedCodeModeProviders = codeModeProviders.map(
			({ provider, active }) => ({
				active,
				toolNames: provider(undefined).map(
					(tool) => tool.topLevelName ?? tool.name,
				),
			}),
		);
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
			runner.createToolContext(
				"runtime-acceptance-exec",
				abortController.signal,
			),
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
			(entry) => entry.name === "pi-agent-comms",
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
			(entry) => entry.name === "pi-codex-conversion",
		)?.directory;
		const bashWasm = await readFile(
			join(
				conversionDir,
				"vendor",
				"tree-sitter-bash",
				"tree-sitter-bash.wasm",
			),
		);
		const providerDir = packageEntries.find(
			(entry) => entry.name === "pi-codex-provider",
		)?.directory;
		const tokenizerDir = join(providerDir, "vendor", "js-tiktoken");
		const [{ Tiktoken }, { default: ranks }] = await Promise.all([
			import(pathToFileURL(join(tokenizerDir, "lite.js")).href),
			import(pathToFileURL(join(tokenizerDir, "ranks", "o200k_base.js")).href),
		]);
		const tokenizer = new Tiktoken(ranks);
		const tokens = tokenizer.encode("runtime-probe-ok");

		const voiceDir = packageEntries.find(
			(entry) => entry.name === "pi-live-voice",
		)?.directory;
		const hostSettingsEntry = createRequire(
			join(voiceDir, "package.json"),
		).resolve("@howaboua/pi-live-voice/host-settings");
		const { hostSettings } = await import(
			pathToFileURL(hostSettingsEntry).href
		);
		const voiceSettings = await hostSettings({ agentDir, models: [] });

		report = {
			packageDirectories: packageEntries
				.map((entry) => repoPath(directory, entry.directory))
				.sort(),
			loadErrors: loaded.errors.map((error) => ({
				path: repoPath(directory, error.path),
				error: error.error,
			})),
			extensionCount: extensions.length,
			extensions,
			tools,
			commands,
			prompts,
			skills: skills.map((skill) => ({
				name: skill.name,
				path: repoPath(directory, skill.filePath),
				explicitOnly: skill.disableModelInvocation,
			})),
			skillDiagnostics,
			runtimeErrors,
			projectEntries,
			execution,
			optionalIntegrations: {
				codeMode: {
					providers: codeModeProviders.length,
					allToolNames: [
						...new Set(
							resolvedCodeModeProviders.flatMap(({ toolNames }) => toolNames),
						),
					].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
					activeToolNames: [
						...new Set(
							resolvedCodeModeProviders
								.filter(({ active }) => active)
								.flatMap(({ toolNames }) => toolNames),
						),
					].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
				},
			},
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

		await runtime.dispose();
		runtime = undefined;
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
