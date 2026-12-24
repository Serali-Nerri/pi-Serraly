import {
	arr,
	int,
	method,
	nullable,
	obj,
	Server,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { pccPlugin } from "../plugin.ts";

// Each hold has its own random key. Never reattach or restart a lost command.
export const PccTerminal = pccPlugin.remote("terminal", {
	version: 1,
	params: { session: SessionId, machine: MachineId, key: str() },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		start: method(obj({ cwd: str(), argv: arr(str()) })),
		write: method(obj({ chars: str() })),
		read: method(
			undefined,
			obj({ text: str(), exit: nullable(int()), dropped: int() }),
		),
		stop: method(obj({})),
	},
});
