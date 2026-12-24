import {
	allow,
	awaitWithContext,
	constant,
	deny,
} from "@earendil-works/pi-roam/v1";
import type { RoamFacetHost } from "../plugin.ts";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import {
	callerOfPrincipal,
	givesTo,
	type RemoteTerminal,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import {
	MachineConnections,
	machineAvailable,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { PccTerminal } from "./terminal.ts";

class Terminal {
	handle: RemoteTerminal | undefined;
	started = false;
	closed = false;
	exit: number | null = null;
	error: Error | undefined;
	output = "";
	dropped = 0;
	ready = Promise.withResolvers<void>();
	decoder = new TextDecoder();
	append(text: string) {
		this.output += text;
		const overflow = this.output.length - 1024 * 1024;
		if (overflow > 0) {
			this.output = this.output.slice(overflow);
			this.dropped += overflow;
		}
		this.ready.resolve();
	}
	close() {
		this.closed = true;
		this.handle?.close();
		this.ready.resolve();
	}
}

export function serveTerminals(host: RoamFacetHost) {
	const grant = allow({});
	const refuse = deny("PCC terminals require the session agent’s Work grant");
	host.serve(
		PccTerminal,
		({ machine, session }, _principal, _admitted, self) => {
			const things = self.get(Things, {});
			const connections = self.registry(MachineConnections);
			const state = self.open(
				async () => new Terminal(),
				(term) => term.close(),
			);
			return {
				async start({ cwd, argv }, context) {
					const term = state.value;
					if (term.started) throw new Error("Terminal already started");
					term.started = true;
					const target = await reachMachine(
						things,
						connections.value,
						session,
						machine,
						context,
					);
					if (!target?.terminals)
						throw new Error("This machine has no native PTY service");
					context.abortSignal?.throwIfAborted();
					if (term.closed) throw new Error("Terminal released");
					const handle = await target.terminals.open({
						cwd,
						argv,
						env: { TERM: "xterm-256color", GIT_OPTIONAL_LOCKS: "0" },
						cols: 120,
						rows: 40,
						onData: (bytes) =>
							term.append(term.decoder.decode(bytes, { stream: true })),
					});
					term.handle = handle;
					void handle.exited
						.then(
							(code) => {
								term.exit = code;
							},
							() => {
								if (term.closed) term.exit = 137;
								else
									term.error = new Error(
										"Terminal connection lost; command outcome unknown",
									);
							},
						)
						.finally(() => term.append(term.decoder.decode()));
					if (term.closed || context.abortSignal?.aborted) {
						term.close();
						throw new Error(
							"Terminal closed during startup; command may have run",
						);
					}
					return null;
				},
				async read(context) {
					const term = state.value;
					if (!term.handle)
						throw new Error(
							"Terminal no longer available; command outcome unknown",
						);
					while (!term.output && term.exit === null && !term.error) {
						term.ready = Promise.withResolvers<void>();
						await awaitWithContext(term.ready.promise, context);
					}
					if (term.error) throw term.error;
					const text = term.output.slice(0, 32768);
					term.output = term.output.slice(text.length);
					const dropped = term.dropped;
					term.dropped = 0;
					return { text, exit: term.output ? null : term.exit, dropped };
				},
				async write({ chars }) {
					const term = state.value;
					if (!term.handle || term.exit !== null || term.closed || term.error)
						throw new Error("Terminal stdin is closed");
					term.handle.write(chars);
					return null;
				},
				async stop() {
					state.value.close();
					return null;
				},
			};
		},
		{
			admit: ({ session, machine }, principal, self) => {
				const caller = callerOfPrincipal(principal);
				if (caller.kind !== "agent" || caller.session !== session)
					return constant(refuse);
				return self.derive([givesTo(self, session, caller)], ([answers]) => {
					const answer = Object.hasOwn(answers, machine)
						? answers[machine]
						: undefined;
					return answer?.implements === Machine.name &&
						machineAvailable(caller, answer)
						? grant
						: refuse;
				});
			},
		},
	);
}
