import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
	CustomMessageEntryDraft,
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { NotesActivation } from "./activation.js";
import type { NotesLifecycle } from "./lifecycle.js";
import { readRoleConfig, roleConfigPath } from "./model-role-config.js";
import { openModelRoleScreen } from "./model-role-screen.js";
import type {
	EffectiveModelRole,
	ModelRoleBroker,
} from "./model-roles-broker.js";
import { modelIsActive } from "./settings.js";
import { selectedWindowRole } from "./window-message.js";
import { windowDetails } from "./windows.js";

const GUIDANCE_TYPE = "notes-compaction:roles";

export interface ModelRoleHandoff {
	id: string;
	activate(ctx: ExtensionContext): Promise<void>;
}

export function createModelRoles(
	pi: ExtensionAPI,
	activation: NotesActivation,
	lifecycle: NotesLifecycle,
	broker?: ModelRoleBroker,
) {
	let roles: EffectiveModelRole[] = [];
	let activeModeLabel: string | undefined;
	let configError: string | undefined;
	let roleIdsChanged: ((ids: string[]) => void) | undefined;
	const load = () => {
		try {
			const base = readRoleConfig();
			const resolved = broker
				? broker.applyOverrides(base.roles)
				: { roles: base.roles, activeLabel: undefined };
			roles = resolved.roles;
			activeModeLabel = resolved.activeLabel;
			configError = undefined;
		} catch (error) {
			roles = [];
			activeModeLabel = undefined;
			configError = error instanceof Error ? error.message : String(error);
		}
		roleIdsChanged?.(roles.map((role) => role.id).sort());
	};
	pi.on("before_agent_start", (event, ctx) => {
		activation.refreshActivation(ctx);
		if (!lifecycle.active) return;
		const previousError = configError;
		load();
		if (configError && configError !== previousError)
			ctx.ui.notify(`Roles unavailable: ${configError}`, "error");
		const startingWindow =
			event.messageType === "custom"
				? windowDetails({ ...event.message, type: "custom_message" })
				: undefined;
		const previous = lifecycle.windows
			.projectBranch(ctx.sessionManager.buildContextEntries())
			.findLast(
				(entry) =>
					entry.type === "custom_message" && entry.customType === GUIDANCE_TYPE,
			);
		const selected =
			startingWindow?.role ??
			selectedWindowRole(ctx.sessionManager.getBranch());
		if (!roles.length && !previous && !selected) return;
		const current = roles.find((role) => role.id === selected);
		const heading = `Current role: ${current?.id ?? (selected ? `${selected} (no longer configured)` : "none")}`;
		const { allowed, blocked, guidance } = broker
			? broker.partitionForContext(roles, ctx)
			: { allowed: roles, blocked: [], guidance: [] };
		const content = !roles.length
			? `${heading}\nNo roles available. Call new_context without role.`
			: blocked.length === 0
				? [
						heading,
						'Roles set focus and clean cross-model handoffs, not permissions. No approval needed to switch or continue in-scope work. Substantial next phase fits another role better→SHOULD switch via new_context({role:"name"}) before starting; subagents MAY also switch roles in place on request. Small remainder/brief detour→MAY stay. MUST save decisions, evidence paths and next step before new_context({role:"name"}). Omit role→keep role.',
						...allowed.map((role) => `- ${role.id}: ${role.description}`),
					].join("\n")
				: [
						heading,
						...guidance,
						...(allowed.length
							? [
									"Compatible in-session roles (omit role to keep current session model):",
									...allowed.map((role) => `- ${role.id}: ${role.description}`),
								]
							: [
									"Call new_context without role to stay on this session model.",
								]),
					].join("\n");
		if (
			startingWindow?.kind !== "window" &&
			previous?.type === "custom_message" &&
			previous.content === content
		)
			return;
		const message: CustomMessageEntryDraft = {
			type: "custom_message",
			customType: GUIDANCE_TYPE,
			content,
			display: false,
			details: {},
		};
		return { message: lifecycle.prepareReminder?.(message) ?? message };
	});

	async function prepare(
		id: string,
		ctx: ExtensionContext,
	): Promise<ModelRoleHandoff> {
		load();
		if (configError)
			throw new Error("Roles unavailable. Ask the user to check /roles.");
		const role = roles.find((candidate) => candidate.id === id);
		if (!role)
			throw new Error(
				`Unknown role ${JSON.stringify(id)}. Use a configured ID or omit role.`,
			);
		const blocked = broker?.blockReason(role, ctx);
		if (blocked) throw new Error(blocked);
		const model = ctx.modelRegistry.find(role.provider, role.model);
		if (!model)
			throw new Error(
				`Role ${id} unavailable. Ask the user to check its model in /roles.`,
			);
		const selectedModel =
			role.contextWindow !== undefined
				? { ...model, contextWindow: role.contextWindow }
				: model;
		if (!lifecycle.active || !modelIsActive(activation.settings, model))
			throw new Error(
				`Notes must be active here and for role ${id}. Ask the user to check /notes.`,
			);
		const session = ctx.sessionManager.getSessionId();
		const source = ctx.model;
		const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
		if (!auth.ok)
			throw new Error(
				`Role ${id} has no provider access. Ask the user to check login or API settings.`,
			);
		return {
			id,
			async activate(current) {
				// A turn-scoped reasoning boost can expire before settlement.
				// The requested role owns the successor window's reasoning.
				if (
					current.sessionManager.getSessionId() !== session ||
					current.model?.provider !== source?.provider ||
					current.model?.id !== source?.id ||
					!lifecycle.active ||
					!modelIsActive(activation.settings, model)
				)
					throw new Error(
						"Session or model changed. Request the role again if still needed.",
					);
				if (
					source?.provider !== selectedModel.provider ||
					source?.id !== selectedModel.id ||
					source?.contextWindow !== selectedModel.contextWindow
				) {
					if (!(await pi.setModel(selectedModel)))
						throw new Error(
							`Could not start role ${id}. Check provider access in /roles and retry.`,
						);
				}
				pi.setThinkingLevel(role.reasoning);
			},
		};
	}

	async function command(args: string, ctx: ExtensionCommandContext) {
		if (args.trim()) {
			ctx.ui.notify("Use /roles to view roles.", "info");
			return;
		}
		if (!ctx.hasUI) {
			ctx.ui.notify(
				`Open /roles in interactive Pi, or edit ${roleConfigPath()}.`,
				"info",
			);
			return;
		}
		load();
		return (await openModelRoleScreen(
			ctx,
			roles,
			roleConfigPath(),
			configError,
			activeModeLabel,
		)) === "notes-tab"
			? ("notes" as const)
			: undefined;
	}
	return {
		prepare,
		command,
		onRoleIdsChanged(listener: (ids: string[]) => void) {
			roleIdsChanged = listener;
		},
	};
}

export function restoreRoleGuidance(
	messages: AgentMessage[],
	branch: readonly SessionEntry[],
): AgentMessage[] {
	if (
		messages.some(
			(message) =>
				message.role === "custom" && message.customType === GUIDANCE_TYPE,
		)
	)
		return messages;
	const summary = messages.findIndex(
		(message) => message.role === "compactionSummary",
	);
	if (summary < 0) return messages;
	const previous = branch.findLast(
		(entry) =>
			entry.type === "custom_message" && entry.customType === GUIDANCE_TYPE,
	);
	if (previous?.type !== "custom_message") return messages;
	// In-run compaction has no new kickoff. Restore the owned entry before its summary.
	return [
		...messages.slice(0, summary),
		{
			role: "custom" as const,
			customType: previous.customType,
			content: previous.content,
			display: false,
			details: previous.details,
			timestamp: Date.parse(previous.timestamp),
		},
		...messages.slice(summary),
	];
}
