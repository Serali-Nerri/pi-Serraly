import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { type ModelRole, readRoleConfig } from "./model-role-config.js";

const MODEL_ROLES_AVAILABLE = "pi-notes-compaction:model-roles:available";
const MODEL_ROLES_REQUEST = "pi-notes-compaction:model-roles:request";
const THINKING_LEVELS = new Set([
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
]);
const MIN_CONTEXT_WINDOW = 128_000;

export interface EffectiveModelRole extends ModelRole {
	contextWindow?: number;
}

interface ModelRoleOverride {
	provider: string;
	model: string;
	reasoning: ModelRole["reasoning"];
	contextWindow?: number;
}

interface ModelRoleOverrideResult {
	label?: string;
	overrides: Record<string, ModelRoleOverride>;
}

interface ModelRoleOverrideProvider {
	resolve(roles: readonly ModelRole[]): ModelRoleOverrideResult | undefined;
}

interface ModelRoleConstraint {
	reason(role: ModelRole, ctx: ExtensionContext): string | undefined;
	guidance?(
		blockedRoles: readonly ModelRole[],
		ctx: ExtensionContext,
	): string | undefined;
}

interface ModelRolesBrokerService {
	protocol: 1;
	registerOverrideProvider(provider: ModelRoleOverrideProvider): () => void;
	registerConstraint(constraint: ModelRoleConstraint): () => void;
	listBaseRoles(): ModelRole[];
}

function parseOverride(value: unknown, roleId: string): ModelRoleOverride {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error(`Invalid model role override for ${roleId}`);
	}
	const record = value as Record<string, unknown>;
	const provider = record["provider"];
	const model = record["model"];
	const reasoning = record["reasoning"];
	if (
		typeof provider !== "string" ||
		!provider.trim() ||
		typeof model !== "string" ||
		!model.trim() ||
		typeof reasoning !== "string" ||
		!THINKING_LEVELS.has(reasoning)
	) {
		throw new Error(`Invalid model role override for ${roleId}`);
	}
	const override: ModelRoleOverride = {
		provider: provider.trim(),
		model: model.trim(),
		reasoning: reasoning as ModelRole["reasoning"],
	};
	const contextWindow = record["contextWindow"];
	if (contextWindow !== undefined) {
		if (
			typeof contextWindow !== "number" ||
			!Number.isSafeInteger(contextWindow) ||
			contextWindow < MIN_CONTEXT_WINDOW
		) {
			throw new Error(`Invalid contextWindow override for ${roleId}`);
		}
		override.contextWindow = contextWindow;
	}
	return override;
}

export function createModelRoleBroker(pi: ExtensionAPI) {
	const overrideProviders = new Set<ModelRoleOverrideProvider>();
	const constraints = new Set<ModelRoleConstraint>();

	const service: ModelRolesBrokerService = {
		protocol: 1,
		registerOverrideProvider(provider) {
			if (!provider || typeof provider.resolve !== "function") {
				throw new Error("Model role override provider requires resolve()");
			}
			overrideProviders.add(provider);
			return () => {
				overrideProviders.delete(provider);
			};
		},
		registerConstraint(constraint) {
			if (!constraint || typeof constraint.reason !== "function") {
				throw new Error("Model role constraint requires reason()");
			}
			constraints.add(constraint);
			return () => {
				constraints.delete(constraint);
			};
		},
		listBaseRoles() {
			return readRoleConfig().roles.map((role) => ({ ...role }));
		},
	};

	const publish = () => pi.events.emit(MODEL_ROLES_AVAILABLE, service);
	const stopRequest = pi.events.on(MODEL_ROLES_REQUEST, publish);
	publish();

	return {
		applyOverrides(baseRoles: readonly ModelRole[]): {
			roles: EffectiveModelRole[];
			activeLabel?: string;
		} {
			const effective = new Map<string, EffectiveModelRole>(
				baseRoles.map((role) => [role.id, { ...role }]),
			);
			let activeLabel: string | undefined;
			for (const provider of overrideProviders) {
				const resolved = provider.resolve(baseRoles);
				if (!resolved) continue;
				if (typeof resolved.label === "string" && resolved.label.trim()) {
					activeLabel = resolved.label.trim();
				}
				for (const [roleId, rawOverride] of Object.entries(
					resolved.overrides ?? {},
				)) {
					const existing = effective.get(roleId);
					if (!existing) continue;
					const override = parseOverride(rawOverride, roleId);
					effective.set(roleId, {
						...existing,
						provider: override.provider,
						model: override.model,
						reasoning: override.reasoning,
						...(override.contextWindow !== undefined
							? { contextWindow: override.contextWindow }
							: {}),
					});
				}
			}
			return {
				roles: [...effective.values()],
				...(activeLabel ? { activeLabel } : {}),
			};
		},
		blockReason(
			role: EffectiveModelRole,
			ctx: ExtensionContext,
		): string | undefined {
			for (const constraint of constraints) {
				const message = constraint.reason(role, ctx);
				if (typeof message === "string" && message.trim()) {
					return message.trim();
				}
			}
			return undefined;
		},
		partitionForContext(
			roles: readonly EffectiveModelRole[],
			ctx: ExtensionContext,
		): {
			allowed: EffectiveModelRole[];
			blocked: EffectiveModelRole[];
			guidance: string[];
		} {
			const allowed: EffectiveModelRole[] = [];
			const blocked: EffectiveModelRole[] = [];
			const blockedByConstraint = new Map<
				ModelRoleConstraint,
				EffectiveModelRole[]
			>();
			for (const role of roles) {
				let denied = false;
				for (const constraint of constraints) {
					const message = constraint.reason(role, ctx);
					if (typeof message === "string" && message.trim()) {
						denied = true;
						const list = blockedByConstraint.get(constraint) ?? [];
						list.push(role);
						blockedByConstraint.set(constraint, list);
					}
				}
				if (denied) blocked.push(role);
				else allowed.push(role);
			}
			const guidance: string[] = [];
			for (const [constraint, deniedRoles] of blockedByConstraint) {
				const note = constraint.guidance?.(deniedRoles, ctx);
				if (typeof note === "string" && note.trim()) {
					guidance.push(note.trim());
				}
			}
			return { allowed, blocked, guidance };
		},
		dispose() {
			stopRequest();
			overrideProviders.clear();
			constraints.clear();
		},
	};
}

export type ModelRoleBroker = ReturnType<typeof createModelRoleBroker>;
