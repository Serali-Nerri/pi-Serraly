// The Google Interactions release ships its compiled extension without declarations.
declare module "@howaboua/pi-google-interactions-provider-beta" {
	import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

	export default function googleInteractions(pi: ExtensionAPI): Promise<void>;
}
