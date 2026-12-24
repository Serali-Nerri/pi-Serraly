import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type ModeTarget, resolveRoleTarget } from "./config.js";
import { resolveActiveMode } from "./state.js";

const MODEL_ROLES_AVAILABLE = "pi-notes-compaction:model-roles:available";
const MODEL_ROLES_REQUEST = "pi-notes-compaction:model-roles:request";

export interface BaseModelRole {
	id: string;
	description: string;
	provider: string;
	model: string;
	reasoning: string;
}

interface RoleOverrideResult {
	label?: string;
	overrides: Record<string, ModeTarget>;
}

interface ModelRolesBroker {
	protocol: 1;
	registerOverrideProvider(provider: {
		resolve(roles: readonly BaseModelRole[]): RoleOverrideResult | undefined;
	}): () => void;
	listBaseRoles(): BaseModelRole[];
}

function isModelRolesBroker(value: unknown): value is ModelRolesBroker {
	return (
		Boolean(value) &&
		typeof value === "object" &&
		"protocol" in (value as object) &&
		(value as Record<string, unknown>)["protocol"] === 1 &&
		typeof (value as Record<string, unknown>)["registerOverrideProvider"] ===
			"function" &&
		typeof (value as Record<string, unknown>)["listBaseRoles"] === "function"
	);
}

export function connectModelRolesBridge(pi: ExtensionAPI, agentDir?: string) {
	let broker: ModelRolesBroker | undefined;
	let unregister: (() => void) | undefined;

	const provider = {
		resolve(roles: readonly BaseModelRole[]): RoleOverrideResult | undefined {
			const active = resolveActiveMode(agentDir);
			if (!active) return undefined;
			const overrides: Record<string, ModeTarget> = {};
			for (const role of roles) {
				const target = resolveRoleTarget(
					active.definition,
					role.id,
					active.providers,
					active.overrides,
				);
				if (target) overrides[role.id] = target;
			}
			return {
				label: active.label,
				overrides,
			};
		},
	};

	const stopAvailable = pi.events.on(MODEL_ROLES_AVAILABLE, (value) => {
		if (!isModelRolesBroker(value) || value === broker) return;
		unregister?.();
		broker = value;
		unregister = value.registerOverrideProvider(provider);
	});
	pi.events.emit(MODEL_ROLES_REQUEST, { protocol: 1 });

	return {
		isConnected(): boolean {
			return broker !== undefined;
		},
		listBaseRoles(): BaseModelRole[] {
			if (!broker) return [];
			return broker.listBaseRoles();
		},
		dispose(): void {
			stopAvailable();
			unregister?.();
			unregister = undefined;
			broker = undefined;
		},
	};
}

export type ModelRolesBridge = ReturnType<typeof connectModelRolesBridge>;
