import { Button } from "@earendil-works/elanor-react";
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import {
	ArrowBackIcon,
	navigate,
	pageHold,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { useEffect, useRef } from "react";
import { messages } from "../messages.ts";
import { pccPlugin } from "../plugin.ts";

const PLUGINS = "pi.chrome.plugins";

/** The Plugins page only offers Home. This goes back to the chat it was opened from. */
function BackFromPlugins() {
	const { t } = useMessages(messages);
	// Re-renders with each page. The address keeps what the route leaves out.
	useRoute();
	const { pathname, search } = window.location;
	const query = new URLSearchParams(search);
	query.delete("modal");
	const here = query.get("app") === PLUGINS;
	const address = pathname + (query.size ? "?" + query : "");
	const from = useRef<string>(undefined);
	useEffect(() => {
		if (!here) from.current = address;
	}, [address, here]);
	return here ? (
		<TitleBarItem id={pccPlugin.id("back-from-plugins")}>
			<Button
				density="compact"
				hierarchy="tertiary"
				// Opened directly: there is no chat to go back to.
				onClick={() => navigate(from.current ?? "/")}
			>
				<ArrowBackIcon />
				{t("back")}
			</Button>
		</TitleBarItem>
	) : null;
}

export function backFromPlugins(self: FacetSelf) {
	pageHold(self, BackFromPlugins);
}
