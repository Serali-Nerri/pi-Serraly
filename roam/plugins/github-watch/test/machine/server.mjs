import { defineFacet } from "@earendil-works/pi-roam/v1";
import {
	thingServer,
	ServerRuntime,
	NodeExecutionEnv,
} from "@earendil-works/pi-roam/v1/server";
import {
	MachineHosts,
	machineStatus,
} from "@earendil-works/pi-roam/v1/server/environments";
import { Fixture, source } from "./contract.mjs";
import { contribute } from "@earendil-works/pi-roam/v1";
export default defineFacet((host) => {
	thingServer(host, Fixture, {
		implement: ({ self, thing }) => ({ status: machineStatus(self, thing) }),
	});
	contribute(host, source.id("host"), (self) => {
		const { home } = self.registry(ServerRuntime).value;
		self.contribute(MachineHosts, {
			kind: Fixture.name,
			connect: async () => ({
				host: {
					home,
					uploads: home,
					hidden: [],
					platform: process.platform === "win32" ? "windows" : "posix",
					env: new NodeExecutionEnv({ cwd: home }),
				},
				close() {},
			}),
		});
	});
});
