import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { loadAgentProfiles } from "../profiles.js";
import {
	type ModeDefinition,
	type ModeTarget,
	modeProviderAliases,
	modesConfigPath,
	readModesConfig,
	resolveMainTarget,
	resolveProfileTarget,
	resolveRoleTarget,
} from "./config.js";
import {
	type BaseModelRole,
	connectModelRolesBridge,
	type ModelRolesBridge,
} from "./roles-bridge.js";
import {
	clearActiveModeState,
	formatModeLabel,
	readActiveModeState,
	readDefaultModelSettings,
	type ResolvedActiveMode,
	resolveActiveMode,
	writeActiveModeState,
	writeDefaultModelSettings,
} from "./state.js";

export interface ModeController {
	activeMode(): string | undefined;
	availableModes(): string[];
	setMode(ctx: ExtensionContext, modeName: string | undefined): Promise<string>;
	dispose(): void;
}

function formatTargetShort(target: ModeTarget): string {
	return `${target.model}(${target.reasoning})`;
}

function describeModeOption(
	mode: ModeDefinition,
	providers: Record<string, string>,
): string {
	if (mode.description) return mode.description;
	const parts: string[] = [];
	try {
		const main = resolveMainTarget(mode, providers);
		if (main) parts.push(`main=${formatTargetShort(main)}`);
	} catch {
		// Ignore unresolved alias in hint
	}
	if (mode.profiles)
		parts.push(`${Object.keys(mode.profiles).length} profiles`);
	if (mode.roles) parts.push(`${Object.keys(mode.roles).length} roles`);
	return parts.join(", ") || "mode";
}

function parseProviderOverrides(
	tokens: readonly string[],
	allowedAliases: ReadonlySet<string>,
): Record<string, string> {
	const overrides: Record<string, string> = {};
	for (const token of tokens) {
		const eq = token.indexOf("=");
		if (eq <= 0 || eq === token.length - 1) {
			throw new Error(
				`Invalid override ${JSON.stringify(token)}. Use alias=provider (for example gemini=google).`,
			);
		}
		const alias = token.slice(0, eq).trim().toLowerCase();
		const provider = token.slice(eq + 1).trim();
		if (!alias || !provider) {
			throw new Error(`Invalid override ${JSON.stringify(token)}.`);
		}
		if (allowedAliases.size > 0 && !allowedAliases.has(alias)) {
			throw new Error(
				`Unknown provider alias ${JSON.stringify(alias)}. Available for this mode: ${[...allowedAliases].join(", ")}.`,
			);
		}
		overrides[alias] = provider;
	}
	return overrides;
}

function collectTargets(
	mode: ModeDefinition,
	providers: Record<string, string>,
	overrides: Record<string, string>,
	profileNames: readonly string[],
	roles: readonly BaseModelRole[],
): {
	main: ModeTarget | undefined;
	profileTargets: Map<string, ModeTarget>;
	roleTargets: Map<string, ModeTarget>;
	unique: ModeTarget[];
} {
	const main = resolveMainTarget(mode, providers, overrides);
	const profileTargets = new Map<string, ModeTarget>();
	for (const name of profileNames) {
		const target = resolveProfileTarget(mode, name, providers, overrides);
		if (target) profileTargets.set(name, target);
	}
	const roleTargets = new Map<string, ModeTarget>();
	for (const role of roles) {
		const target = resolveRoleTarget(mode, role.id, providers, overrides);
		if (target) roleTargets.set(role.id, target);
	}
	const seen = new Map<string, ModeTarget>();
	const add = (target: ModeTarget | undefined) => {
		if (!target) return;
		const key = `${target.provider}/${target.model}`;
		if (!seen.has(key)) seen.set(key, target);
	};
	add(main);
	for (const target of profileTargets.values()) add(target);
	for (const target of roleTargets.values()) add(target);
	return { main, profileTargets, roleTargets, unique: [...seen.values()] };
}

async function applySelectedMode(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	rolesBridge: ModelRolesBridge,
	modeName: string,
	overrideTokens: readonly string[] = [],
): Promise<string> {
	const config = readModesConfig();
	if (!config) {
		throw new Error(
			`No modes configured. Create ${modesConfigPath()} to define modes.`,
		);
	}
	const normalized = modeName.trim().toLowerCase();
	const mode = config.modes[normalized];
	if (!mode) {
		const available = Object.keys(config.modes);
		throw new Error(
			`Unknown mode ${JSON.stringify(modeName)}. Available: ${available.length ? `${available.join(", ")}, ` : ""}off, status`,
		);
	}
	const referencedAliases = new Set(modeProviderAliases(mode));
	if (overrideTokens.length > 0 && referencedAliases.size === 0) {
		throw new Error(
			`Mode ${JSON.stringify(normalized)} does not use $provider aliases.`,
		);
	}
	const overrides = parseProviderOverrides(overrideTokens, referencedAliases);
	const baseProfiles = await loadAgentProfiles({ includeModeOverlay: false });
	const baseRoles = rolesBridge.isConnected()
		? rolesBridge.listBaseRoles()
		: [];
	const { main, profileTargets, roleTargets, unique } = collectTargets(
		mode,
		config.providers,
		overrides,
		[...baseProfiles.keys()],
		baseRoles,
	);

	// Validate every referenced model and provider credential before changing state.
	const missingModels: string[] = [];
	const missingAuth = new Set<string>();
	for (const target of unique) {
		const found = ctx.modelRegistry.find(target.provider, target.model);
		if (!found) {
			missingModels.push(`${target.provider}/${target.model}`);
			continue;
		}
		const auth = await ctx.modelRegistry.getApiKeyAndHeaders(found);
		if (!auth.ok) missingAuth.add(target.provider);
	}
	if (missingModels.length > 0) {
		throw new Error(`Unavailable model(s): ${missingModels.join(", ")}`);
	}
	if (missingAuth.size > 0) {
		throw new Error(
			`Missing credentials for provider(s): ${[...missingAuth].join(", ")}`,
		);
	}

	const summaryParts: string[] = [];
	if (main) {
		const lockQuery: {
			protocol: 1;
			ctx: ExtensionContext;
			target: { provider: string; model: string };
			lock?: { reason: string };
		} = {
			protocol: 1,
			ctx,
			target: { provider: main.provider, model: main.model },
		};
		pi.events.emit("pi-shepherdr:mode-session-lock:v1", lockQuery);
		if (lockQuery.lock) {
			writeDefaultModelSettings(main);
			summaryParts.push(
				`session kept on ${ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "current model"} (${lockQuery.lock.reason})`,
			);
		} else {
			const baseModel = ctx.modelRegistry.find(main.provider, main.model);
			if (!baseModel) {
				throw new Error(`Model unavailable: ${main.provider}/${main.model}`);
			}
			const selectedModel =
				main.contextWindow !== undefined
					? { ...baseModel, contextWindow: main.contextWindow }
					: baseModel;
			const alreadySelected =
				ctx.model?.provider === selectedModel.provider &&
				ctx.model.id === selectedModel.id &&
				ctx.model.contextWindow === selectedModel.contextWindow;
			if (!alreadySelected) {
				const switched = await pi.setModel(selectedModel);
				if (!switched) {
					throw new Error(
						`Could not switch to ${selectedModel.provider}/${selectedModel.id}: no credentials`,
					);
				}
			}
			pi.setThinkingLevel(main.reasoning);
			writeDefaultModelSettings(main);
			summaryParts.push(
				`${selectedModel.provider}/${selectedModel.id} (${pi.getThinkingLevel()})`,
			);
		}
	}

	writeActiveModeState({
		mode: normalized,
		...(Object.keys(overrides).length > 0 ? { providers: overrides } : {}),
	});

	summaryParts.push(`${profileTargets.size} profiles`);
	if (rolesBridge.isConnected()) {
		summaryParts.push(`${roleTargets.size} roles`);
	}
	const label = formatModeLabel(normalized, overrides);
	return `Mode: ${label} — ${summaryParts.join(", ")}`;
}

async function formatStatus(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	rolesBridge: ModelRolesBridge,
): Promise<string> {
	const lines: string[] = [];
	let active: ResolvedActiveMode | undefined;
	try {
		active = resolveActiveMode();
		lines.push(`Mode: ${active ? active.label : "off"}`);
	} catch (error) {
		lines.push(
			`Mode: error (${error instanceof Error ? error.message : String(error)})`,
		);
	}
	if (ctx.model) {
		lines.push(
			`Session: ${ctx.model.provider}/${ctx.model.id} (${pi.getThinkingLevel()})`,
		);
	}
	const defaults = readDefaultModelSettings();
	if (defaults) {
		lines.push(
			`Default: ${defaults.provider}/${defaults.model} (${defaults.reasoning})`,
		);
	}
	try {
		const profiles = await loadAgentProfiles({
			includeModeOverlay: Boolean(active),
		});
		if (profiles.size > 0) {
			const entries = [...profiles.values()].map((profile) => {
				const short = profile.model.includes("/")
					? profile.model.split("/").slice(1).join("/")
					: profile.model;
				return `${profile.name}=${short}(${profile.thinking})`;
			});
			lines.push(`Profiles: ${entries.join(", ")}`);
		}
	} catch (error) {
		lines.push(
			`Profiles: error (${error instanceof Error ? error.message : String(error)})`,
		);
	}
	if (rolesBridge.isConnected()) {
		try {
			const baseRoles = rolesBridge.listBaseRoles();
			if (baseRoles.length > 0) {
				const entries = baseRoles.map((role) => {
					const override = active
						? resolveRoleTarget(
								active.definition,
								role.id,
								active.providers,
								active.overrides,
							)
						: undefined;
					const model = override?.model ?? role.model;
					const reasoning = override?.reasoning ?? role.reasoning;
					return `${role.id}=${model}(${reasoning})`;
				});
				lines.push(`Roles: ${entries.join(", ")}`);
			}
		} catch (error) {
			lines.push(
				`Roles: error (${error instanceof Error ? error.message : String(error)})`,
			);
		}
	}
	lines.push(`Config: ${modesConfigPath()}`);
	return lines.join("\n");
}

export function registerModeController(pi: ExtensionAPI): ModeController {
	const rolesBridge = connectModelRolesBridge(pi);

	const safeReadConfig = () => {
		try {
			return readModesConfig();
		} catch {
			return undefined;
		}
	};

	const safeActiveMode = () => {
		try {
			return readActiveModeState()?.mode;
		} catch {
			return undefined;
		}
	};

	const setMode = async (
		ctx: ExtensionContext,
		modeName: string | undefined,
		overrideTokens: readonly string[] = [],
	): Promise<string> => {
		if (!modeName || modeName.trim().toLowerCase() === "off") {
			const hadActive = clearActiveModeState();
			return hadActive
				? "Mode: off — using base profiles and roles."
				: "Mode: off (already using base profiles and roles).";
		}
		return applySelectedMode(pi, ctx, rolesBridge, modeName, overrideTokens);
	};

	pi.registerCommand("mode", {
		description:
			"Switch global model mode across session, defaults, profiles, and Agent Comms roles",
		getArgumentCompletions: (argumentPrefix) => {
			const config = safeReadConfig();
			const modeNames = config ? Object.keys(config.modes) : [];
			const trimmed = argumentPrefix.trim();
			const endsWithSpace = /\s$/.test(argumentPrefix);
			const tokens = trimmed ? trimmed.split(/\s+/) : [];

			if (tokens.length === 0 || (tokens.length === 1 && !endsWithSpace)) {
				const prefix = (tokens[0] ?? "").toLowerCase();
				const items = [...modeNames, "off", "status"]
					.filter((name) => name.startsWith(prefix))
					.map((name) => {
						const description =
							name === "off"
								? "Clear active mode and use base profiles/roles"
								: name === "status"
									? "Show active mode and effective mappings"
									: config?.modes[name]
										? describeModeOption(config.modes[name], config.providers)
										: undefined;
						return {
							value: name,
							label: name,
							...(description ? { description } : {}),
						};
					});
				return items.length > 0 ? items : null;
			}

			const modeName = tokens[0]!.toLowerCase();
			const mode = config?.modes[modeName];
			if (!mode || !config) return null;
			const aliases = modeProviderAliases(mode);
			if (aliases.length === 0) return null;

			const usedAliases = new Set(
				tokens
					.slice(1, endsWithSpace ? tokens.length : tokens.length - 1)
					.map((t) => t.split("=")[0]?.toLowerCase())
					.filter(Boolean),
			);
			const currentToken = endsWithSpace ? "" : (tokens.at(-1) ?? "");
			const prefixTokens = endsWithSpace ? tokens : tokens.slice(0, -1);
			const prefixBase = prefixTokens.join(" ");
			const items = aliases
				.filter((alias) => !usedAliases.has(alias))
				.filter((alias) => `${alias}=`.startsWith(currentToken.toLowerCase()))
				.map((alias) => ({
					value: `${prefixBase} ${alias}=${config.providers[alias] ?? ""}`,
					label: `${alias}=`,
					description: config.providers[alias]
						? `default: ${config.providers[alias]}`
						: "provider override",
				}));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const tokens = args.trim().split(/\s+/).filter(Boolean);
			if (tokens.length === 0) {
				if (!ctx.hasUI) {
					ctx.ui.notify(await formatStatus(pi, ctx, rolesBridge), "info");
					return;
				}
				let config;
				try {
					config = readModesConfig();
				} catch (error) {
					ctx.ui.notify(
						error instanceof Error ? error.message : String(error),
						"error",
					);
					return;
				}
				if (!config || Object.keys(config.modes).length === 0) {
					ctx.ui.notify(
						`No modes configured. Define modes in ${modesConfigPath()}.`,
						"info",
					);
					return;
				}
				const active = safeActiveMode();
				const choices = Object.entries(config.modes).map(([name, mode]) => {
					const tag = active === name ? " [active]" : "";
					return `${name}${tag} — ${describeModeOption(mode, config.providers)}`;
				});
				choices.push(
					`off${!active ? " [active]" : ""} — Use base profiles and roles`,
				);
				choices.push("status — Show effective session, profiles, and roles");
				const picked = await ctx.ui.select("Select model mode", choices);
				if (!picked) return;
				const selected = picked.split(/[\s—]/)[0]!.toLowerCase();
				if (selected === "status") {
					ctx.ui.notify(await formatStatus(pi, ctx, rolesBridge), "info");
					return;
				}
				try {
					const message = await setMode(
						ctx,
						selected === "off" ? undefined : selected,
					);
					ctx.ui.notify(message, "info");
				} catch (error) {
					ctx.ui.notify(
						error instanceof Error ? error.message : String(error),
						"error",
					);
				}
				return;
			}

			const first = tokens[0]!.toLowerCase();
			if (first === "status") {
				ctx.ui.notify(await formatStatus(pi, ctx, rolesBridge), "info");
				return;
			}
			if (first === "off") {
				if (tokens.length > 1) {
					ctx.ui.notify("Usage: /mode off", "error");
					return;
				}
				try {
					ctx.ui.notify(await setMode(ctx, undefined), "info");
				} catch (error) {
					ctx.ui.notify(
						error instanceof Error ? error.message : String(error),
						"error",
					);
				}
				return;
			}
			try {
				const message = await setMode(ctx, first, tokens.slice(1));
				ctx.ui.notify(message, "info");
			} catch (error) {
				ctx.ui.notify(
					error instanceof Error ? error.message : String(error),
					"error",
				);
			}
		},
	});

	pi.on("session_shutdown", () => {
		rolesBridge.dispose();
	});

	return {
		activeMode: safeActiveMode,
		availableModes() {
			const config = safeReadConfig();
			return config ? Object.keys(config.modes) : [];
		},
		setMode(ctx, modeName) {
			return setMode(ctx, modeName);
		},
		dispose() {
			rolesBridge.dispose();
		},
	};
}
