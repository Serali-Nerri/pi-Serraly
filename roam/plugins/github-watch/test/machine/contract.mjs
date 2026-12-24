import { plugin, obj } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
export const source = plugin("watchtest.machine");
export const Fixture = source.thing("fixture", {
	implements: Machine,
	version: 1,
	input: obj({}),
	ticks: {},
	seed: { name: "Offline", input: {} },
});
