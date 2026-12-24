// Web facet of howaboua.pcc: native Pi Roam Settings panel and translations.

import { Stack, Tabs } from "@earendil-works/elanor-react";
import {
	contribute,
	defineFacet,
	Translations,
} from "@earendil-works/pi-roam/v1";
import {
	CodeIcon,
	ErrorLine,
	InputRow,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useMessages,
	useWatch,
	useWorkspace,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import {
	entryRenderer,
	ToolCards,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	ModelPicker,
	useSessionModels,
} from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import { registerExecutionCards } from "./ui/execution-cards.tsx";
import { registerNotebook } from "./notebook/pane.tsx";
import { backFromPlugins } from "./ui/back-from-plugins.tsx";
import { persistent } from "./persistent.ts";
import { persistentControl } from "./shared/roam-persistent/web.tsx";
import { ToolExposureSettings } from "./ui/tool-exposure-settings.tsx";
import {
	BindingStatusEntry,
	PccSettingsKind,
	RECOMMENDED,
	TimeReminderEntry,
} from "./contract.ts";
import { change, UseRecommended } from "./shared/roam-recommended/row.tsx";
import styles from "./ui/execution.module.css";
import { messages } from "./messages.ts";
import { pccPlugin, ShellCompletion } from "./plugin.ts";
import {
	type ModelScopeMode,
	normalizeModelOverrideKey,
} from "./model-scope.ts";

export default defineFacet((host, self) => {
	contribute(host, pccPlugin.id("execution-cards"), (store) => {
		const cards = store.registry(ToolCards);
		registerExecutionCards(store, (name) => cards.value?.get(name)?.value.card);
	});
	entryRenderer(self, ShellCompletion, function ShellNotice({ entry }) {
		const { t } = useMessages(messages);
		const { exitCode, output } = entry.data;
		const status =
			exitCode === null
				? t("shellLost")
				: exitCode === 0
					? t("shellFinished")
					: t("shellFailed", exitCode);
		return output ? (
			<details className={styles["activity"]}>
				<summary>{status}</summary>
				<pre>{output}</pre>
			</details>
		) : (
			<span className={styles["activity"]}>{status}</span>
		);
	});
	entryRenderer(
		self,
		BindingStatusEntry,
		function BindingNotice({ entry, committed }) {
			if (/bindings$/i.test(entry.data.title)) return null;
			const message = committed?.model?.[0];
			return (
				<details className={styles["activity"]}>
					<summary>{entry.data.title}</summary>
					<pre>
						{typeof message?.content === "string" ? message.content : undefined}
					</pre>
				</details>
			);
		},
	);
	// The agent’s clock. People have their own.
	entryRenderer(self, TimeReminderEntry, () => null);
	persistentControl(host, self, pccPlugin, persistent);
	registerNotebook(self);
	backFromPlugins(self);
	thingPage(self, PccSettingsKind, {
		title: messages.message("kindTitle"),
		icon: CodeIcon,
		views: [],
		configuration: true,
		settings: { component: PccSettings },
	});
	self.contribute(Translations, messages.translations);
});

const STANDARD_REMINDER_MINUTES = [0, 30, 60] as const;

type OverrideChoice = "on" | "off" | "remove";

function ImageDescriptionModel({
	workspace,
	value,
	onChange,
}: {
	workspace: ThingSettingsProps<typeof PccSettingsKind>["workspace"];
	value: string;
	onChange?: (value: string) => void;
}) {
	const { t } = useMessages(messages);
	const place = useWorkspace(workspace, ["info"]);
	const ready = place.kind === "ready";
	const offered = useSessionModels(
		ready ? workspace : undefined,
		ready && place.held.data.info.kind === SessionWorkspace.name
			? "own"
			: "new",
	);
	if (offered.kind === "failed") return <ErrorLine text={offered.error} />;
	if (offered.kind === "unavailable") return <ErrorLine text={offered.why} />;
	const slash = value.indexOf("/");
	return (
		<>
			<RowHeading>{t("imageDescriptionModel")}</RowHeading>
			<RowList>
				<ModelPicker
					variant="rows"
					models={
						offered.kind === "ready"
							? offered.rows.map((row) => ({
									...row,
									// Descriptions run without thinking, so there is no level to offer.
									models: row.models.map((model) => ({
										...model,
										reasoning: false,
									})),
								}))
							: undefined
					}
					value={
						slash > 0
							? {
									provider: value.slice(0, slash) as ModelChoice["provider"],
									model: value.slice(slash + 1) as ModelChoice["model"],
									thinking: "off",
								}
							: null
					}
					{...(onChange && {
						onChange: ({ provider, model }) => onChange(provider + "/" + model),
						onNone: () => onChange(""),
					})}
				/>
			</RowList>
		</>
	);
}

function PccSettings(props: ThingSettingsProps<typeof PccSettingsKind>) {
	const { held, readOnly } = props;
	const { t } = useMessages(messages);
	// Watch values directly so inherited (read-only) settings panels still display current configuration.
	const readable = held.can.configure;
	const configure = readOnly ? undefined : readable;
	const viewImageFallback = useWatch(readable?.viewImageFallback);
	const imageDescriptionModel = useWatch(readable?.imageDescriptionModel);
	const autoReasoning = useWatch(readable?.autoReasoning);
	const timeReminderMinutes = useWatch(readable?.timeReminderMinutes);
	const modelScope = useWatch(readable?.modelScope);
	const modelOverrides = useWatch(readable?.modelOverrides);
	const cells = useWatch(readable?.cells);
	const notebook = useWatch(readable?.notebook);
	const allowShell = useWatch(readable?.allowShell);
	const action = useAction(held);
	const [draftOverride, setDraftOverride] = useState("");
	const [overrideError, setOverrideError] = useState<string | undefined>(
		undefined,
	);

	if (
		!readable ||
		viewImageFallback === undefined ||
		imageDescriptionModel === undefined ||
		autoReasoning === undefined ||
		timeReminderMinutes === undefined ||
		modelScope === undefined ||
		modelOverrides === undefined ||
		cells === undefined ||
		notebook === undefined ||
		allowShell === undefined
	) {
		return null;
	}

	const scopeOptions: readonly { value: ModelScopeMode; label: string }[] = [
		{ value: "all", label: t("modelScopeAll") },
		{ value: "automatic", label: t("modelScopeAutomatic") },
		{ value: "selected", label: t("modelScopeSelected") },
	];

	const reminderValues: number[] = STANDARD_REMINDER_MINUTES.includes(
		timeReminderMinutes as (typeof STANDARD_REMINDER_MINUTES)[number],
	)
		? [...STANDARD_REMINDER_MINUTES]
		: [...STANDARD_REMINDER_MINUTES, timeReminderMinutes].sort((a, b) => a - b);

	const reminderOptions = reminderValues.map((minutes) => ({
		value: String(minutes),
		label:
			minutes === 0
				? t("timeReminderOff")
				: t("timeReminderMinutesValue", minutes),
	}));

	const overrideEntries = Object.entries(modelOverrides).sort(([a], [b]) =>
		a.localeCompare(b),
	);
	const overrideOptions: readonly { value: OverrideChoice; label: string }[] = [
		{ value: "on", label: t("overrideOn") },
		{ value: "off", label: t("overrideOff") },
		{ value: "remove", label: t("overrideRemove") },
	];

	const onOff = (value: boolean) => t(value ? "overrideOn" : "overrideOff");
	const scopeLabel = (scope: ModelScopeMode) =>
		scopeOptions.find(({ value }) => value === scope)?.label ?? scope;
	const reminderLabel = (minutes: number) =>
		minutes === 0
			? t("timeReminderOff")
			: t("timeReminderMinutesValue", minutes);
	const recommended = [
		...change(t("cells"), onOff(cells), onOff(RECOMMENDED.cells)),
		...change(t("notebook"), onOff(notebook), onOff(RECOMMENDED.notebook)),
		...change(
			t("modelScope"),
			scopeLabel(modelScope),
			scopeLabel(RECOMMENDED.modelScope),
		),
		...change(
			t("timeReminder"),
			reminderLabel(timeReminderMinutes),
			reminderLabel(RECOMMENDED.timeReminderMinutes),
		),
		...change(
			t("autoReasoning"),
			onOff(autoReasoning),
			onOff(RECOMMENDED.autoReasoning),
		),
	];
	const useRecommended = () =>
		void action.run(async (ctx) => {
			if (!configure) return;
			await configure.setCells({ enabled: RECOMMENDED.cells }, ctx);
			await configure.setNotebook({ enabled: RECOMMENDED.notebook }, ctx);
			await configure.setModelScope({ scope: RECOMMENDED.modelScope }, ctx);
			await configure.setTimeReminderMinutes(
				{ minutes: RECOMMENDED.timeReminderMinutes },
				ctx,
			);
			await configure.setAutoReasoning(
				{ enabled: RECOMMENDED.autoReasoning },
				ctx,
			);
		});

	const submitOverride = () => {
		if (!configure) return;
		const normalized = normalizeModelOverrideKey(draftOverride);
		if (!normalized) {
			setOverrideError(t("overrideInvalid"));
			return;
		}
		setOverrideError(undefined);
		setDraftOverride("");
		void action.run((ctx) =>
			configure.setModelOverride({ key: normalized, enabled: true }, ctx),
		);
	};

	return (
		<Tabs.Root defaultValue="general">
			<Stack gap="medium">
				<div className={styles["settingsTabs"]}>
					<Tabs.List aria-label={t("kindTitle")}>
						<Tabs.Tab value="general">{t("groupGeneral")}</Tabs.Tab>
						<Tabs.Tab value="tools">{t("toolExposure")}</Tabs.Tab>
						<Tabs.Tab value="overrides">{t("groupOverrides")}</Tabs.Tab>
						<Tabs.Indicator />
					</Tabs.List>
				</div>
				<Tabs.Panel value="general">
					<RowList>
						<SwitchRow
							checked={cells}
							description={t("cellsLine")}
							label={t("cells")}
							{...(configure && {
								onChange: (enabled) =>
									void action.run((ctx) =>
										configure.setCells({ enabled }, ctx),
									),
							})}
						/>
						<SwitchRow
							checked={notebook}
							description={t("notebookLine")}
							label={t("notebook")}
							{...(configure &&
								cells && {
									onChange: (enabled) =>
										void action.run((ctx) =>
											configure.setNotebook({ enabled }, ctx),
										),
								})}
						/>
						<PickRow<ModelScopeMode>
							presentation="dropdown"
							description={t("modelScopeLine")}
							label={t("modelScope")}
							{...(configure && {
								onPick: (scope) =>
									void action.run((ctx) =>
										configure.setModelScope({ scope }, ctx),
									),
							})}
							options={scopeOptions}
							value={modelScope}
						/>
						<SwitchRow
							label={t("viewImageFallback")}
							description={t("viewImageFallbackLine")}
							checked={viewImageFallback}
							{...(configure && {
								onChange: (value) =>
									void action.run((ctx) =>
										configure.setViewImageFallback({ value }, ctx),
									),
							})}
						/>
						<PickRow
							presentation="dropdown"
							description={t("timeReminderLine")}
							label={t("timeReminder")}
							{...(configure && {
								onPick: (value) => {
									const minutes = Number(value);
									void action.run((ctx) =>
										configure.setTimeReminderMinutes({ minutes }, ctx),
									);
								},
							})}
							options={reminderOptions}
							value={String(timeReminderMinutes)}
						/>
						<SwitchRow
							checked={allowShell}
							description={t("allowShellLine")}
							label={t("allowShell")}
							{...(configure && {
								onChange: (enabled) =>
									void action.run((ctx) =>
										configure.setAllowShell({ enabled }, ctx),
									),
							})}
						/>
						<SwitchRow
							checked={autoReasoning}
							description={t("autoReasoningLine")}
							label={t("autoReasoning")}
							{...(configure && {
								onChange: (enabled) =>
									void action.run((ctx) =>
										configure.setAutoReasoning({ enabled }, ctx),
									),
							})}
						/>
					</RowList>
					{viewImageFallback ? (
						<ImageDescriptionModel
							workspace={props.workspace}
							value={imageDescriptionModel}
							{...(configure && {
								onChange: (value) =>
									void action.run((ctx) =>
										configure.setImageDescriptionModel({ value }, ctx),
									),
							})}
						/>
					) : null}
					{configure && (
						<UseRecommended
							changes={recommended}
							pending={action.pending}
							apply={useRecommended}
						/>
					)}
				</Tabs.Panel>
				<Tabs.Panel value="tools">
					<ToolExposureSettings {...props} />
				</Tabs.Panel>
				<Tabs.Panel value="overrides">
					<Stack gap="small">
						<RowNote>{t("overridesNote")}</RowNote>
						<RowList>
							{overrideEntries.map(([key, enabled]) =>
								configure ? (
									<PickRow
										presentation="dropdown"
										key={key}
										label={key}
										onPick={(choice) => {
											const next = choice === "remove" ? null : choice === "on";
											void action.run((ctx) =>
												configure.setModelOverride({ key, enabled: next }, ctx),
											);
										}}
										options={overrideOptions}
										value={enabled ? "on" : "off"}
									/>
								) : (
									<ValueRow
										key={key}
										label={key}
										value={enabled ? t("overrideOn") : t("overrideOff")}
									/>
								),
							)}
							{configure ? (
								<InputRow
									label={t("overrideAdd")}
									onChange={(value) => {
										setDraftOverride(value);
										if (overrideError) setOverrideError(undefined);
									}}
									onSubmit={submitOverride}
									placeholder={t("overrideAddPlaceholder")}
									value={draftOverride}
								/>
							) : null}
						</RowList>
						{overrideError !== undefined && <ErrorLine text={overrideError} />}
					</Stack>
				</Tabs.Panel>
				{action.error !== undefined && <ErrorLine text={action.error} />}
			</Stack>
		</Tabs.Root>
	);
}
