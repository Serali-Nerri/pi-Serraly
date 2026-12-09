import {
	type ExtensionAPI,
	SkillInvocationMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { Container } from "@earendil-works/pi-tui";
import {
	MENTION_MESSAGE_TYPE,
	type MentionDeliveryDetails,
} from "./delivery.js";

export function registerMentionRenderer(pi: ExtensionAPI): void {
	pi.registerMessageRenderer<MentionDeliveryDetails>(
		MENTION_MESSAGE_TYPE,
		(message, { expanded, outputPad }) => {
			const skills = message.details?.skills;
			if (!skills?.length) return undefined;
			const container = new Container();
			for (const skill of skills) {
				const component = new SkillInvocationMessageComponent(
					skill,
					undefined,
					outputPad,
				);
				if (expanded) component.setExpanded(true);
				container.addChild(component);
			}
			return container;
		},
	);
}
