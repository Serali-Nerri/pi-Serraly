// Public settings and time reminder contract for howaboua.pcc.

import {
	admin,
	arr,
	Session,
	SessionId,
	type Static,
	bool,
	editor,
	type IdOf,
	int,
	map,
	method,
	nullable,
	obj,
	oneOf,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { AgentTools } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { MODEL_SCOPE_MODES } from "./model-scope.ts";
import { pccPlugin } from "./plugin.ts";

export const BindingStatusEntry = pccPlugin.entry<{ title: string }>(
	"binding-status",
);

export const TimeReminderEntry = pccPlugin.entry<{ observedAt: number }>(
	"time-reminder",
);

export { messages } from "./messages.ts";

const ModelScopeSchema = oneOf(...MODEL_SCOPE_MODES);
const ModelOverridesSchema = map(bool());
const Exposure = oneOf("direct", "deferred", "hidden", "disabled");
export const ToolExposure = map(Exposure);
export type ToolExposure = Static<typeof ToolExposure>;
const CatalogueRow = obj({
	name: str(),
	grouped: bool(),
	members: arr(obj({ id: str(), signature: str(), initial: Exposure })),
});
export type CatalogueRow = Static<typeof CatalogueRow>;
export const ToolCatalogue = pccPlugin.remote("tool-catalogue", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: { list: method(obj({}), arr(CatalogueRow)) },
	ticks: { configure: { gives: ["list"] } },
});

/** What new settings start with, and what “Use recommended” goes back to. */
export const RECOMMENDED = {
	cells: true,
	notebook: true,
	modelScope: "all",
	autoReasoning: true,
	timeReminderMinutes: 60,
} as const;

/** PCC settings thing kind (`howaboua.pcc.settings`), overridable per workspace/session. */
export const PccSettingsKind = pccPlugin.thing("settings", {
	implements: AgentTools,
	version: 3,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: {
		viewImageFallback: bool(),
		imageDescriptionModel: str(),
		autoReasoning: bool(),
		timeReminderMinutes: int({ min: 0, max: 1440 }),
		modelScope: ModelScopeSchema,
		modelOverrides: ModelOverridesSchema,
		cells: bool(),
		notebook: bool(),
		allowShell: bool(),
		toolExposure: ToolExposure,
	},
	methods: {
		setViewImageFallback: method(obj({ value: bool() }), bool()),
		setImageDescriptionModel: method(obj({ value: str() }), str()),
		setAutoReasoning: method(obj({ enabled: bool() }), bool()),
		setTimeReminderMinutes: method(
			obj({ minutes: int({ min: 0, max: 1440 }) }),
			int({ min: 0, max: 1440 }),
		),
		setModelScope: method(obj({ scope: ModelScopeSchema }), ModelScopeSchema),
		setModelOverride: method(
			obj({ key: str(), enabled: nullable(bool()) }),
			ModelOverridesSchema,
		),
		setCells: method(obj({ enabled: bool() }), bool()),
		setNotebook: method(obj({ enabled: bool() }), bool()),
		setAllowShell: method(obj({ enabled: bool() }), bool()),
		setToolExposure: method(
			obj({ ids: arr(str()), mode: nullable(Exposure) }),
			ToolExposure,
		),
	},
	ticks: {
		use: {
			label: messages.message("tickUse"),
			for: "agents",
			gives: [
				"viewImageFallback",
				"imageDescriptionModel",
				"autoReasoning",
				"timeReminderMinutes",
				"modelScope",
				"modelOverrides",
				"cells",
				"notebook",
				"allowShell",
				"toolExposure",
			],
			atLeast: viewer,
		},
		configure: {
			label: messages.message("tickConfigure"),
			for: "people",
			gives: [
				"viewImageFallback",
				"imageDescriptionModel",
				"autoReasoning",
				"timeReminderMinutes",
				"modelScope",
				"modelOverrides",
				"cells",
				"notebook",
				"allowShell",
				"toolExposure",
				"setToolExposure",
				"setViewImageFallback",
				"setImageDescriptionModel",
				"setAutoReasoning",
				"setTimeReminderMinutes",
				"setModelScope",
				"setModelOverride",
				"setCells",
				"setNotebook",
				"setAllowShell",
			],
			atLeast: editor,
		},
	},
	input: obj({}),
	seed: { name: "PCC", input: {} },
});

/** A PCC settings thing's id. */
export type PccSettingsId = IdOf<typeof PccSettingsKind>;

/** A PCC settings thing's id schema. */
export const PccSettingsId = str<PccSettingsId>();
