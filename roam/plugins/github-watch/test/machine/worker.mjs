import { defineFacet } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import { Fixture } from "./contract.mjs";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
export default defineFacet((_host, self) => {
	thingHarness(self, Fixture);
	self.contribute(MachineEnvs, [
		{
			kind: Fixture.name,
			env: async (_machine, _workspace, { folder }) =>
				new NodeExecutionEnv({ cwd: folder }),
			process: async (
				_machine,
				_workspace,
				{ folder },
				{ argv, onStdout, env },
			) => {
				appendFileSync(
					join(folder, "calls"),
					JSON.stringify({ argv, env }) + "\n",
				);
				const { account, version, done } = JSON.parse(
					readFileSync(join(folder, "fixture"), "utf8"),
				);
				const endpoint = argv[3];
				if (endpoint === "user" && version === "offline")
					throw new Error("connection reset");
				if (endpoint === "user" && version === "timeout")
					throw new Error("request timed out");
				if (endpoint === "user" && version === "invalid") {
					onStdout(Buffer.from("{"));
					return {
						close() {},
						write() {},
						closeStdin() {},
						exited: Promise.resolve(0),
					};
				}
				if (endpoint === "user" && (version === "401" || version === "403")) {
					onStdout(Buffer.from("HTTP/2 " + version + "\n\n{}"));
					return {
						close() {},
						write() {},
						closeStdin() {},
						exited: Promise.resolve(1),
					};
				}
				const page = {
					nodes: [],
					pageInfo: { hasNextPage: false, endCursor: null },
				};
				let body;
				if (endpoint === "user") body = { node_id: account };
				else if (endpoint === "repos/org/repo")
					body = { full_name: "org/repo" };
				else if (endpoint === "repos/org/repo/issues/1")
					body = { number: 1, pull_request: {} };
				else if (endpoint === "graphql")
					body = {
						data: {
							repository: {
								pullRequest: {
									state: "OPEN",
									merged: false,
									headRefOid: version.repeat(40),
									comments: page,
									reviews: page,
									reviewThreads: page,
								},
							},
						},
					};
				else if (endpoint === "repos/org/repo/actions/runs/2")
					body = done
						? { status: "completed", conclusion: "success", run_attempt: 1 }
						: { status: "queued" };
				else throw new Error("Unknown fixture request");
				onStdout(
					Buffer.from(
						'HTTP/2 200 OK\nETag: "watch"\n\n' + JSON.stringify(body),
					),
				);
				return {
					close() {},
					write() {},
					closeStdin() {},
					exited: Promise.resolve(0),
				};
			},
		},
	]);
});
