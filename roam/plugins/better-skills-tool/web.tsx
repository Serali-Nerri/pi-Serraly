import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	ErrorLine,
	MenuBookIcon,
	RowList,
	SwitchRow,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useMessages,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { SKILL_MENTION, SkillsSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { skillsPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	composerPart(self, {
		slot: "suggestions",
		part: skillsPlugin.id("dollar"),
		trigger: { character: "$", spaces: 2 },
		completes: {
			kind: "mentions",
			types: [SKILL_MENTION],
		},
	});
	thingPage(self, SkillsSettingsKind, {
		title: messages.message("kindTitle"),
		icon: MenuBookIcon,
		views: [],
		configuration: true,
		settings: { component: SkillsSettings },
	});
	self.contribute(Translations, messages.translations);
});

function SkillsSettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof SkillsSettingsKind>) {
	const { t } = useMessages(messages);
	const readable = held.can.configure;
	const configure = readOnly ? undefined : readable;
	const enabled = useWatch(readable?.enabled);

	const action = useAction(held);
	if (enabled === undefined) return null;
	return (
		<>
			<RowList>
				<SwitchRow
					checked={enabled}
					description={t("enabledLine")}
					label={t("enabled")}
					{...(configure && {
						onChange: (next: boolean) =>
							void action.run((ctx) =>
								configure.setEnabled({ enabled: next }, ctx),
							),
					})}
				/>
			</RowList>
			{action.error !== undefined && <ErrorLine text={action.error} />}
		</>
	);
}
