import {
	bool,
	defineFacet,
	forbidden,
	obj,
	type PiRoamPrincipal,
	type SessionId,
	str,
	until,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	SessionAccess,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";

import {
	DEFAULT_GH_HOST,
	DEFAULT_TIMEOUT_SECONDS,
	GitHubWatchSettingsKind,
} from "./contract.ts";
import { serveStore, WatchStore } from "./polling/store.ts";
import { type RoamContext, githubWatchPlugin } from "./plugin.ts";
import { serveWebhook, webhookConfigured } from "./webhook/webhook.ts";
import { githubHost } from "./shared/targets.ts";
import { inheritedSettings } from "./shared/roam-settings/inherited.ts";

const defaults = {
	enabled: true,
	repoFilter: "",
	ghHost: DEFAULT_GH_HOST,
};
const SettingsValue = githubWatchPlugin.thingValue(
	GitHubWatchSettingsKind,
	"config",
	{
		version: 3,
		schema: obj({
			enabled: bool(),
			repoFilter: str(),
			ghHost: str(),
		}),
		empty: defaults,
		migrate(old, from) {
			if (
				(from !== 1 && from !== 2) ||
				!old ||
				typeof old !== "object" ||
				Array.isArray(old)
			)
				throw new Error("Invalid GitHub Watch settings migration");
			const { enabled, repoFilter, ghHost } = { ...defaults, ...old };
			return { enabled, repoFilter, ghHost };
		},
	},
);

function requireOwner(
	principal: PiRoamPrincipal | undefined,
	session: SessionId,
) {
	if (principal?.kind !== "worker" || principal.session !== session) {
		throw forbidden(
			"Only the watching session's worker can manage its watches",
		);
	}
}

async function sessionAccess(session: SessionId, ctx: RoamContext) {
	const principal = ctx.principal;
	if (principal?.kind !== "person") throw forbidden("People only");
	const access = await ctx.get(SessionAccess, {
		session,
		callerKey: callerKey(principal),
	});
	const grant = await until(access.answer, (value) => value !== undefined, ctx);
	if (!grant?.ticks.includes("read"))
		throw forbidden("Session read access required");
	return grant.ticks.includes("send");
}

export default defineFacet((host, self) => {
	serveStore(host);
	serveWebhook(host, async (event, ctx) => {
		const store = await ctx.get(WatchStore, {});
		await store.nudge(event, ctx);
	});
	self.contribute(SessionRemoved, async (session, ctx) => {
		const store = await ctx.get(WatchStore, {});
		await store.removeSession({ session }, ctx);
	});

	thingServer(host, GitHubWatchSettingsKind, {
		values: [SettingsValue],
		making: async (made, ctx) => {
			await SettingsValue.start(
				made.thing,
				await inheritedSettings(GitHubWatchSettingsKind, made, defaults, ctx),
				ctx,
			);
		},
		implement: ({ thing, workspace, self: objSelf }) => {
			const settings = SettingsValue.at(objSelf, thing);
			const store = objSelf.get(WatchStore, {});
			return {
				enabled: () => objSelf.derive([settings.value], ([s]) => s.enabled),
				webhookConfigured: () =>
					objSelf.derive(
						[settings.value],
						([s]) => s.ghHost === DEFAULT_GH_HOST && webhookConfigured(),
					),
				repoFilter: () =>
					objSelf.derive([settings.value], ([s]) => s.repoFilter),
				ghHost: () => objSelf.derive([settings.value], ([s]) => s.ghHost),
				dashboard: async ({ session }, ctx) => {
					if (workspace !== session)
						throw forbidden("Open GitHub Watch in the selected session");
					const canControl = await sessionAccess(session, ctx);
					return store.dashboard(
						{
							session,
							settings: thing,
							canControl,
						},
						ctx,
					);
				},
				control: async (input, ctx) => {
					if (workspace !== input.session)
						throw forbidden("Open GitHub Watch in the selected session");
					if (!(await sessionAccess(input.session, ctx)))
						throw forbidden("Session send access required");
					if (input.action === "resume" && !settings.value.value.enabled)
						throw forbidden("GitHub Watch is disabled");
					return store.control({ ...input, settings: thing }, ctx);
				},
				setEnabled: async ({ enabled }, ctx) => {
					await settings.update((draft) => {
						draft.enabled = enabled;
						return draft;
					}, ctx);
					return enabled;
				},
				setConfig: async (input, ctx) => {
					let saved;
					await settings.update((draft) => {
						if (input.repoFilter !== undefined)
							draft.repoFilter = input.repoFilter.trim();
						if (input.ghHost !== undefined)
							draft.ghHost = githubHost(input.ghHost.trim() || DEFAULT_GH_HOST);
						saved = {
							repoFilter: draft.repoFilter,
							ghHost: draft.ghHost,
						};
						return draft;
					}, ctx);
					if (!saved) throw new Error("Settings not saved");
					return saved;
				},
				watch: async (input, ctx) => {
					requireOwner(ctx.principal, input.session);
					const cfg = settings.value.value;
					if (!cfg.enabled) throw forbidden("GitHub Watch is disabled");
					return store.watch(
						{
							...input,
							host: cfg.ghHost,
							timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
							settings: thing,
						},
						ctx,
					);
				},
				status: async (input, ctx) => {
					requireOwner(ctx.principal, input.session);
					return store.status(input, ctx);
				},
				cancel: async (input, ctx) => {
					requireOwner(ctx.principal, input.session);
					return store.cancel(
						{ ...input, host: settings.value.value.ghHost },
						ctx,
					);
				},
			};
		},
	});
});
